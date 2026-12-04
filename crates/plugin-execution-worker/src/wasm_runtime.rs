use std::sync::{Arc, Mutex};

use wasmtime::{
    Config, Engine, Instance, Linker, Module, Store, StoreLimits, StoreLimitsBuilder, Val, ValType,
};

pub const DEFAULT_FUEL_LIMIT: u64 = 1_000_000;
pub const DEFAULT_MEMORY_LIMIT_BYTES: usize = 8 * 1024 * 1024;

struct WorkerStoreState {
    limits: StoreLimits,
}

pub trait WasmHostcallChannel: Send {
    fn fs_read(&mut self, path: &str) -> Result<Vec<u8>, String>;
}

type SharedHostcallChannel = Arc<Mutex<dyn WasmHostcallChannel>>;

pub struct ComputeRuntime {
    engine: Engine,
    module: Option<Module>,
    store: Option<Store<WorkerStoreState>>,
    instance: Option<Instance>,
    fuel_limit: u64,
    memory_limit_bytes: usize,
}

impl ComputeRuntime {
    pub fn new(fuel_limit: u64, memory_limit_bytes: usize) -> Result<Self, String> {
        let mut config = Config::new();
        config.consume_fuel(true);
        config.wasm_multi_memory(false);
        let engine = Engine::new(&config).map_err(|error| error.to_string())?;
        Ok(Self {
            engine,
            module: None,
            store: None,
            instance: None,
            fuel_limit,
            memory_limit_bytes,
        })
    }

    pub fn telemetry(&self) -> (u64, usize) {
        (self.fuel_limit, self.memory_limit_bytes)
    }

    pub fn has_module(&self) -> bool {
        self.module.is_some()
    }

    pub fn set_limits(&mut self, fuel_limit: u64, memory_limit_bytes: usize) {
        self.fuel_limit = fuel_limit;
        self.memory_limit_bytes = memory_limit_bytes;
    }

    pub fn load(&mut self, bytes: &[u8]) -> Result<(), String> {
        let module = Module::new(&self.engine, bytes).map_err(|error| error.to_string())?;
        self.module = Some(module);
        self.store = None;
        self.instance = None;
        Ok(())
    }

    pub fn invoke(&mut self, function: &str, args: &[i64]) -> Result<Vec<i64>, InvokeFailure> {
        self.invoke_inner(function, args, None)
    }

    pub fn invoke_with_hostcall(
        &mut self,
        function: &str,
        args: &[i64],
        hostcall: SharedHostcallChannel,
    ) -> Result<Vec<i64>, InvokeFailure> {
        self.invoke_inner(function, args, Some(hostcall))
    }

    fn invoke_inner(
        &mut self,
        function: &str,
        args: &[i64],
        hostcall: Option<SharedHostcallChannel>,
    ) -> Result<Vec<i64>, InvokeFailure> {
        let module = self
            .module
            .clone()
            .ok_or_else(|| InvokeFailure::failed("no module loaded"))?;
        if self.instance.is_none() {
            let state = WorkerStoreState {
                limits: StoreLimitsBuilder::new()
                    .memory_size(self.memory_limit_bytes)
                    .instances(1)
                    .memories(1)
                    .tables(1)
                    .trap_on_grow_failure(true)
                    .build(),
            };
            let mut store = Store::new(&self.engine, state);
            store.limiter(|state| &mut state.limits);
            store
                .set_fuel(self.fuel_limit)
                .map_err(|error| InvokeFailure::failed(error.to_string()))?;
            let mut linker = Linker::new(&self.engine);
            if let Some(hostcall) = hostcall {
                linker
                    .func_wrap(
                        "modus",
                        "fs_read",
                        move |mut caller: wasmtime::Caller<'_, WorkerStoreState>,
                              path_ptr: i32,
                              path_len: i32,
                              output_ptr: i32,
                              output_capacity: i32| {
                            fs_read_hostcall(
                                &mut caller,
                                &hostcall,
                                path_ptr,
                                path_len,
                                output_ptr,
                                output_capacity,
                            )
                        },
                    )
                    .map_err(|error| InvokeFailure::failed(error.to_string()))?;
            }
            let instance = linker
                .instantiate(&mut store, &module)
                .map_err(|error| InvokeFailure::failed(format!("{error:?}")))?;
            self.store = Some(store);
            self.instance = Some(instance);
        }
        let store = self
            .store
            .as_mut()
            .ok_or_else(|| InvokeFailure::failed("missing wasm store"))?;
        let instance = self
            .instance
            .ok_or_else(|| InvokeFailure::failed("missing wasm instance"))?;
        store
            .set_fuel(self.fuel_limit)
            .map_err(|error| InvokeFailure::failed(error.to_string()))?;
        let func = instance
            .get_func(&mut *store, function)
            .ok_or_else(|| InvokeFailure::failed(format!("missing export: {function}")))?;
        let ty = func.ty(&*store);
        let params = ty.params().collect::<Vec<_>>();
        if params.len() != args.len() {
            return Err(InvokeFailure::failed("argument count mismatch"));
        }
        let mut values = Vec::with_capacity(args.len());
        for (ty, value) in params.iter().zip(args.iter().copied()) {
            match ty {
                ValType::I32 => values
                    .push(Val::I32(i32::try_from(value).map_err(|_| {
                        InvokeFailure::failed("i32 argument overflow")
                    })?)),
                ValType::I64 => values.push(Val::I64(value)),
                _ => return Err(InvokeFailure::failed("unsupported parameter type")),
            }
        }
        let mut results = vec![Val::I64(0); ty.results().len()];
        func.call(&mut *store, &values, &mut results)
            .map_err(InvokeFailure::trap_or_failure)?;
        let mut converted = Vec::with_capacity(results.len());
        for value in results {
            match value {
                Val::I32(value) => converted.push(value as i64),
                Val::I64(value) => converted.push(value),
                _ => return Err(InvokeFailure::failed("unsupported result type")),
            }
        }
        Ok(converted)
    }
}

const MAX_HOSTCALL_PATH_BYTES: usize = 4096;

fn validated_hostcall_path_len(path_len: i32) -> Option<usize> {
    let path_len = usize::try_from(path_len).ok()?;
    (path_len > 0 && path_len <= MAX_HOSTCALL_PATH_BYTES).then_some(path_len)
}

fn fs_read_hostcall(
    caller: &mut wasmtime::Caller<'_, WorkerStoreState>,
    hostcall: &SharedHostcallChannel,
    path_ptr: i32,
    path_len: i32,
    output_ptr: i32,
    output_capacity: i32,
) -> i32 {
    let Some(path_len) = validated_hostcall_path_len(path_len) else {
        return -1;
    };
    if path_ptr < 0 || output_ptr < 0 || output_capacity < 0 {
        return -1;
    }
    let Some(memory) = caller
        .get_export("memory")
        .and_then(|export| export.into_memory())
    else {
        return -1;
    };
    let mut path_bytes = vec![0u8; path_len];
    if memory
        .read(&*caller, path_ptr as usize, &mut path_bytes)
        .is_err()
    {
        return -1;
    }
    let Ok(path) = std::str::from_utf8(&path_bytes) else {
        return -1;
    };
    let data = match hostcall.lock() {
        Ok(mut channel) => match channel.fs_read(path) {
            Ok(data) => data,
            Err(_) => return -2,
        },
        Err(_) => return -2,
    };
    if data.len() > output_capacity as usize {
        return -3;
    }
    if memory
        .write(&mut *caller, output_ptr as usize, &data)
        .is_err()
    {
        return -1;
    }
    i32::try_from(data.len()).unwrap_or(-1)
}

#[derive(Debug)]
pub struct InvokeFailure {
    pub error: String,
    pub trapped: bool,
}

impl InvokeFailure {
    fn failed(error: impl Into<String>) -> Self {
        Self {
            error: error.into(),
            trapped: false,
        }
    }

    fn trap_or_failure(error: wasmtime::Error) -> Self {
        let trap_kind = error
            .downcast_ref::<wasmtime::Trap>()
            .map(|trap| format!("{trap:?}"));
        let trapped = trap_kind.is_some()
            || error.chain().any(|cause| {
                let cause = cause.to_string();
                cause.contains("forcing trap") || cause.contains("memory growth failure")
            });
        Self {
            error: format!("trap={trap_kind:?} error={error:?}"),
            trapped,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(source: &str) -> Vec<u8> {
        wat::parse_str(source).unwrap()
    }

    #[test]
    fn compute_fixture_invokes_successfully() {
        let mut runtime =
            ComputeRuntime::new(DEFAULT_FUEL_LIMIT, DEFAULT_MEMORY_LIMIT_BYTES).unwrap();
        runtime
            .load(&fixture(
                r#"(module (func (export "answer") (result i64) i64.const 42))"#,
            ))
            .unwrap();
        assert_eq!(runtime.invoke("answer", &[]).unwrap(), vec![42]);
    }

    #[test]
    fn fuel_bomb_traps_through_fuel() {
        let mut runtime = ComputeRuntime::new(1_000, DEFAULT_MEMORY_LIMIT_BYTES).unwrap();
        runtime
            .load(&fixture(
                r#"(module (func (export "spin") (loop $l br $l)))"#,
            ))
            .unwrap();
        let failure = runtime.invoke("spin", &[]).unwrap_err();
        assert!(failure.trapped, "{}", failure.error);
        assert!(failure.error.contains("OutOfFuel"), "{}", failure.error);
    }

    #[test]
    fn memory_bomb_traps_at_store_limit() {
        let mut runtime = ComputeRuntime::new(DEFAULT_FUEL_LIMIT, 128 * 1024).unwrap();
        runtime
            .load(&fixture(
                r#"(module (memory 1) (func (export "grow") (drop (memory.grow (i32.const 200)))))"#,
            ))
            .unwrap();
        let failure = runtime.invoke("grow", &[]).unwrap_err();
        assert!(failure.trapped, "{}", failure.error);
    }

    struct MockHostcall {
        deny: bool,
    }

    impl WasmHostcallChannel for MockHostcall {
        fn fs_read(&mut self, path: &str) -> Result<Vec<u8>, String> {
            assert_eq!(path, "/scope/file.txt");
            if self.deny {
                Err("outside_scope".into())
            } else {
                Ok(vec![1, 2, 3, 4])
            }
        }
    }

    fn fs_read_fixture() -> Vec<u8> {
        fixture(
            r#"(module
              (import "modus" "fs_read" (func $fs_read (param i32 i32 i32 i32) (result i32)))
              (memory (export "memory") 1)
              (data (i32.const 0) "/scope/file.txt")
              (func (export "read") (result i32)
                i32.const 0 i32.const 15 i32.const 128 i32.const 16 call $fs_read))"#,
        )
    }

    #[test]
    fn declared_fs_read_hostcall_writes_allowed_bytes() {
        let mut runtime =
            ComputeRuntime::new(DEFAULT_FUEL_LIMIT, DEFAULT_MEMORY_LIMIT_BYTES).unwrap();
        runtime.load(&fs_read_fixture()).unwrap();
        let hostcall = Arc::new(Mutex::new(MockHostcall { deny: false }));
        assert_eq!(
            runtime.invoke_with_hostcall("read", &[], hostcall).unwrap(),
            vec![4]
        );
    }

    #[test]
    fn denied_fs_read_hostcall_returns_typed_negative_code() {
        let mut runtime =
            ComputeRuntime::new(DEFAULT_FUEL_LIMIT, DEFAULT_MEMORY_LIMIT_BYTES).unwrap();
        runtime.load(&fs_read_fixture()).unwrap();
        let hostcall = Arc::new(Mutex::new(MockHostcall { deny: true }));
        assert_eq!(
            runtime.invoke_with_hostcall("read", &[], hostcall).unwrap(),
            vec![-2]
        );
    }

    #[test]
    fn committed_l4_fixture_invokes_fs_read_import() {
        struct ExactMock;
        impl WasmHostcallChannel for ExactMock {
            fn fs_read(&mut self, path: &str) -> Result<Vec<u8>, String> {
                assert_eq!(path, "/tmp/modus-l4-scope/inside.txt");
                Ok(vec![0u8; 10])
            }
        }
        let mut runtime =
            ComputeRuntime::new(DEFAULT_FUEL_LIMIT, DEFAULT_MEMORY_LIMIT_BYTES).unwrap();
        runtime
            .load(include_bytes!(
                "../../plugin-execution-supervisor/fixtures/fs_read.wasm"
            ))
            .unwrap();
        let hostcall = Arc::new(Mutex::new(ExactMock));
        assert_eq!(
            runtime
                .invoke_with_hostcall("read_inside", &[], hostcall)
                .unwrap(),
            vec![10]
        );
    }

    #[test]
    fn linear_memory_persists_between_invocations() {
        let mut runtime = ComputeRuntime::new(DEFAULT_FUEL_LIMIT, 128 * 1024).unwrap();
        runtime
            .load(&fixture(
                r#"(module
                  (memory 1)
                  (func (export "grow_once") (result i32) (memory.grow (i32.const 1)))
                  (func (export "size") (result i32) (memory.size)))"#,
            ))
            .unwrap();
        assert_eq!(runtime.invoke("grow_once", &[]).unwrap(), vec![1]);
        assert_eq!(runtime.invoke("size", &[]).unwrap(), vec![2]);
    }

    #[test]
    fn directed_memory_fill_persists_and_returns_previous_size() {
        let mut runtime = ComputeRuntime::new(250_000_000, 192 * 1024 * 1024).unwrap();
        runtime
            .load(&fixture(
                r#"(module
                  (memory 1)
                  (func (export "pressurize") (result i32)
                    (local $old i32)
                    i32.const 2879
                    memory.grow
                    local.set $old
                    i32.const 0
                    i32.const 0
                    i32.const 188743680
                    memory.fill
                    local.get $old))"#,
            ))
            .unwrap();
        assert_eq!(runtime.invoke("pressurize", &[]).unwrap(), vec![1]);
    }

    #[test]
    fn unknown_hostcall_never_instantiates() {
        let mut runtime =
            ComputeRuntime::new(DEFAULT_FUEL_LIMIT, DEFAULT_MEMORY_LIMIT_BYTES).unwrap();
        runtime
            .load(&fixture(
                r#"(module (import "host" "call" (func $call)) (func (export "run") call $call))"#,
            ))
            .unwrap();
        let failure = runtime.invoke("run", &[]).unwrap_err();
        assert!(!failure.trapped, "{}", failure.error);
        assert!(
            failure.error.contains("unknown import"),
            "{}",
            failure.error
        );
    }
    #[test]
    fn hostcall_path_length_is_bounded_before_host_allocation() {
        assert_eq!(validated_hostcall_path_len(0), None);
        assert_eq!(validated_hostcall_path_len(-1), None);
        assert_eq!(
            validated_hostcall_path_len((MAX_HOSTCALL_PATH_BYTES + 1) as i32),
            None
        );
        assert_eq!(validated_hostcall_path_len(i32::MAX), None);
        assert_eq!(
            validated_hostcall_path_len(MAX_HOSTCALL_PATH_BYTES as i32),
            Some(MAX_HOSTCALL_PATH_BYTES)
        );
    }
}

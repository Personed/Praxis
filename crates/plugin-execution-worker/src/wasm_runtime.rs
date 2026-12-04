use wasmtime::{
    Config, Engine, Linker, Module, Store, StoreLimits, StoreLimitsBuilder, Val, ValType,
};

pub const DEFAULT_FUEL_LIMIT: u64 = 1_000_000;
pub const DEFAULT_MEMORY_LIMIT_BYTES: usize = 8 * 1024 * 1024;

struct WorkerStoreState {
    limits: StoreLimits,
}

pub struct ComputeRuntime {
    engine: Engine,
    module: Option<Module>,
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

    pub fn load(&mut self, bytes: &[u8]) -> Result<(), String> {
        let module = Module::new(&self.engine, bytes).map_err(|error| error.to_string())?;
        self.module = Some(module);
        Ok(())
    }

    pub fn invoke(&mut self, function: &str, args: &[i64]) -> Result<Vec<i64>, InvokeFailure> {
        let module = self
            .module
            .as_ref()
            .ok_or_else(|| InvokeFailure::failed("no module loaded"))?;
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
        let linker = Linker::new(&self.engine);
        let instance = linker
            .instantiate(&mut store, module)
            .map_err(|error| InvokeFailure::failed(format!("{error:?}")))?;
        let func = instance
            .get_func(&mut store, function)
            .ok_or_else(|| InvokeFailure::failed(format!("missing export: {function}")))?;
        let ty = func.ty(&store);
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
        func.call(&mut store, &values, &mut results)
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
}

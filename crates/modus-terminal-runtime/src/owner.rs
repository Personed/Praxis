//! Transport-independent terminal ownership composition.
//!
//! `TerminalService` owns live PTY/runtime state while `TerminalEffectOwner`
//! attaches the externally visible effect policy: registration/host event
//! dispatch, latest-snapshot persistence, removal flushes and shutdown flushes.
//! It still contains no renderer, SQLite or window types; embeddings provide
//! those as callbacks.

use crate::{
    PtyHost, TerminalEffectDispatcher, TerminalHostPoll, TerminalPersistenceScheduler,
    TerminalService, TerminalServiceError, TerminalServiceNotification,
};
use modus_terminal_core::contracts::TerminalEvent;
use modus_terminal_core::host_protocol::OrderedEnv;
use modus_terminal_core::runtime::{TerminalRemoval, TerminalSnapshot};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

type PersistCallback =
    Arc<dyn Fn(&TerminalSnapshot, crate::TerminalPersistenceReason) + Send + Sync>;
type EmitCallback = Arc<dyn Fn(TerminalEvent) + Send + Sync>;
type DisposeCallback = Arc<dyn Fn(&str) + Send + Sync>;
type PublishCallback = Arc<dyn Fn() + Send + Sync>;

/// Adapter callbacks supplied by the embedding application.
pub struct TerminalEffectCallbacks {
    persist: PersistCallback,
    emit: EmitCallback,
    dispose: DisposeCallback,
    publish: PublishCallback,
}

impl TerminalEffectCallbacks {
    pub fn new(
        persist: impl Fn(&TerminalSnapshot, crate::TerminalPersistenceReason) + Send + Sync + 'static,
        emit: impl Fn(TerminalEvent) + Send + Sync + 'static,
        dispose: impl Fn(&str) + Send + Sync + 'static,
        publish: impl Fn() + Send + Sync + 'static,
    ) -> Self {
        Self {
            persist: Arc::new(persist),
            emit: Arc::new(emit),
            dispose: Arc::new(dispose),
            publish: Arc::new(publish),
        }
    }
}

enum TerminalServiceStart {
    Ready(PtyHost),
    Lazy(Box<dyn Fn() -> std::io::Result<PtyHost> + Send + Sync>),
}

/// Live terminal service plus the TypeScript-compatible external effect policy.
pub struct TerminalEffectOwner {
    service: Arc<TerminalService>,
    dispatcher: Arc<TerminalEffectDispatcher>,
    persist: PersistCallback,
}

impl TerminalEffectOwner {
    pub fn start(
        host: PtyHost,
        fallback_cwd: impl Into<String>,
        agent_env: OrderedEnv,
        callbacks: TerminalEffectCallbacks,
    ) -> Self {
        Self::start_with_throttle(
            host,
            fallback_cwd,
            agent_env,
            callbacks,
            crate::TERMINAL_PERSIST_THROTTLE,
        )
    }

    /// Starts owner/reverse-facing state without starting the PTY host process.
    /// The logical service exists immediately; the host factory is invoked only
    /// by the first operation that must write a host command.
    pub fn start_lazy(
        factory: impl Fn() -> std::io::Result<PtyHost> + Send + Sync + 'static,
        fallback_cwd: impl Into<String>,
        agent_env: OrderedEnv,
        callbacks: TerminalEffectCallbacks,
    ) -> Self {
        Self::start_lazy_with_throttle(
            factory,
            fallback_cwd,
            agent_env,
            callbacks,
            crate::TERMINAL_PERSIST_THROTTLE,
        )
    }

    pub(crate) fn start_with_throttle(
        host: PtyHost,
        fallback_cwd: impl Into<String>,
        agent_env: OrderedEnv,
        callbacks: TerminalEffectCallbacks,
        throttle: Duration,
    ) -> Self {
        Self::start_inner(
            TerminalServiceStart::Ready(host),
            fallback_cwd,
            agent_env,
            callbacks,
            throttle,
        )
    }

    pub(crate) fn start_lazy_with_throttle(
        factory: impl Fn() -> std::io::Result<PtyHost> + Send + Sync + 'static,
        fallback_cwd: impl Into<String>,
        agent_env: OrderedEnv,
        callbacks: TerminalEffectCallbacks,
        throttle: Duration,
    ) -> Self {
        Self::start_inner(
            TerminalServiceStart::Lazy(Box::new(factory)),
            fallback_cwd,
            agent_env,
            callbacks,
            throttle,
        )
    }

    fn start_inner(
        service_start: TerminalServiceStart,
        fallback_cwd: impl Into<String>,
        agent_env: OrderedEnv,
        callbacks: TerminalEffectCallbacks,
        throttle: Duration,
    ) -> Self {
        let service_slot = Arc::new(Mutex::new(None::<Weak<TerminalService>>));
        let persist = callbacks.persist.clone();
        let scheduler = TerminalPersistenceScheduler::with_throttle(
            {
                let service_slot = Arc::clone(&service_slot);
                let persist = persist.clone();
                move |terminal_id| {
                    let service = lock(&service_slot).as_ref().and_then(Weak::upgrade);
                    if let Some(service) = service
                        && let Some(snapshot) = service.snapshot(terminal_id)
                    {
                        persist(&snapshot, crate::TerminalPersistenceReason::Throttle);
                    }
                }
            },
            throttle,
        );
        let dispatcher = Arc::new(TerminalEffectDispatcher::new(
            scheduler,
            {
                let emit = callbacks.emit.clone();
                move |event| emit(event)
            },
            {
                let persist = persist.clone();
                move |snapshot, reason| persist(snapshot, reason)
            },
            {
                let dispose = callbacks.dispose.clone();
                move |terminal_id| dispose(terminal_id)
            },
            {
                let publish = callbacks.publish.clone();
                move || publish()
            },
        ));
        let sink = {
            let dispatcher = Arc::clone(&dispatcher);
            Arc::new(move |notification| match notification {
                TerminalServiceNotification::Registered { effects } => {
                    dispatcher.dispatch_registration(&effects);
                }
                TerminalServiceNotification::Host(TerminalHostPoll::Host { effects })
                | TerminalServiceNotification::Host(TerminalHostPoll::Disconnected { effects }) => {
                    dispatcher.dispatch_runtime(&effects);
                }
                TerminalServiceNotification::Host(
                    TerminalHostPoll::MalformedLine { .. } | TerminalHostPoll::Stderr(_),
                ) => {}
            })
        };
        let service = Arc::new(match service_start {
            TerminalServiceStart::Ready(host) => {
                TerminalService::start(host, fallback_cwd, agent_env, Some(sink))
            }
            TerminalServiceStart::Lazy(factory) => {
                TerminalService::start_lazy(factory, fallback_cwd, agent_env, Some(sink))
            }
        });
        *lock(&service_slot) = Some(Arc::downgrade(&service));
        Self {
            service,
            dispatcher,
            persist,
        }
    }

    pub fn service(&self) -> &TerminalService {
        &self.service
    }

    /// Shared service handle for adapters such as the reverse-RPC handler.
    /// Owner-level operations (`remove_terminal`, shutdown persistence) must
    /// still go through this owner rather than bypassing its effect policy.
    pub fn service_arc(&self) -> Arc<TerminalService> {
        Arc::clone(&self.service)
    }

    pub fn dispatcher(&self) -> &TerminalEffectDispatcher {
        &self.dispatcher
    }

    /// Removes a terminal with TypeScript's persistence ordering: cancel any
    /// throttled timer first, then synchronously persist the captured snapshot.
    pub fn remove_terminal(
        &self,
        terminal_id: &str,
    ) -> Result<Option<TerminalRemoval>, TerminalServiceError> {
        self.dispatcher.scheduler().cancel_pending(terminal_id);
        let removal = self.service.remove(terminal_id)?;
        if let Some(removal) = &removal {
            (self.persist)(
                &TerminalSnapshot {
                    id: removal.info.id.clone(),
                    info: removal.info.clone(),
                    rendered: removal.rendered.clone(),
                },
                crate::TerminalPersistenceReason::Removal,
            );
        }
        Ok(removal)
    }

    /// Flushes every retained terminal synchronously, suppresses pending timer
    /// callbacks, then drops the service so its pump performs host shutdown.
    pub fn shutdown(&self) {
        self.dispatcher.scheduler().clear();
        for info in self.service.list() {
            if let Some(snapshot) = self.service.snapshot(&info.id) {
                (self.persist)(&snapshot, crate::TerminalPersistenceReason::Shutdown);
            }
        }
        self.service.shutdown();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use modus_terminal_core::contracts::TerminalOrigin;
    use modus_terminal_core::host_protocol::TerminalSpawnInput;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::mpsc::Receiver;
    use std::thread;
    use std::time::Instant;

    static NEXT_SCRIPT: AtomicU64 = AtomicU64::new(0);

    fn fake_host() -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "modus-owner-fake-host-{}-{}.sh",
            std::process::id(),
            NEXT_SCRIPT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::write(
            &path,
            "#!/bin/sh\nwhile IFS= read -r line; do\n  case \"$line\" in\n    *'\"type\":\"spawn\"'*) printf '%s\\n' '{\"type\":\"spawned\",\"id\":\"t\",\"pid\":123}' ;;\n    *'\"type\":\"write\"'*) printf '%s\\n' '{\"type\":\"data\",\"id\":\"t\",\"data\":\"ok\"}' ;;\n    *'\"type\":\"kill\"'*) printf '%s\\n' '{\"type\":\"exit\",\"id\":\"t\",\"exit_code\":7}' ;;\n    *'\"type\":\"shutdown\"'*) exit 0 ;;\n  esac\ndone\n",
        )
        .unwrap();
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&path, permissions).unwrap();
        path
    }

    fn input() -> TerminalSpawnInput {
        TerminalSpawnInput {
            workspace_id: "w".into(),
            cwd: "/".into(),
            shell: "/bin/sh".into(),
            cols: 80,
            rows: 24,
            origin: TerminalOrigin::Agent,
            command: Some("cmd".into()),
            title: None,
            session_id: None,
            run_id: None,
            args: None,
        }
    }

    fn owner(
        throttle: Duration,
    ) -> (
        TerminalEffectOwner,
        Receiver<(TerminalSnapshot, crate::TerminalPersistenceReason)>,
        Receiver<String>,
    ) {
        let (persist_sender, persisted) = std::sync::mpsc::channel();
        let (event_sender, events) = std::sync::mpsc::channel();
        let owner = TerminalEffectOwner::start_with_throttle(
            PtyHost::spawn(fake_host()).unwrap(),
            "/",
            OrderedEnv::default(),
            TerminalEffectCallbacks::new(
                move |snapshot, reason| persist_sender.send((snapshot.clone(), reason)).unwrap(),
                move |event| {
                    let kind = match event {
                        TerminalEvent::Created { .. } => "created",
                        TerminalEvent::Data { .. } => "data",
                        TerminalEvent::Exit { .. } => "exit",
                    };
                    event_sender.send(kind.to_string()).unwrap();
                },
                |_| {},
                || {},
            ),
            throttle,
        );
        (owner, persisted, events)
    }

    fn wait_until(mut predicate: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            if predicate() {
                return;
            }
            thread::sleep(Duration::from_millis(10));
        }
        panic!("condition did not become true");
    }

    #[test]
    fn lazy_owner_shutdown_without_first_use_does_not_start_host() {
        let starts = Arc::new(AtomicU64::new(0));
        let host_path = fake_host();
        let owner = TerminalEffectOwner::start_lazy(
            {
                let starts = Arc::clone(&starts);
                move || {
                    starts.fetch_add(1, Ordering::Relaxed);
                    PtyHost::spawn(&host_path)
                }
            },
            "/",
            OrderedEnv::default(),
            TerminalEffectCallbacks::new(|_, _| {}, |_| {}, |_| {}, || {}),
        );

        assert!(owner.service().list().is_empty());
        owner.shutdown();
        owner.shutdown();
        assert_eq!(starts.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn output_timer_persists_the_latest_atomic_snapshot() {
        let (owner, persisted, events) = owner(Duration::from_millis(20));
        owner.service().spawn_terminal("t", &input()).unwrap();
        assert_eq!(
            events.recv_timeout(Duration::from_secs(1)).unwrap(),
            "created"
        );
        owner.service().write("t", "x").unwrap();
        let (snapshot, reason) = persisted
            .recv_timeout(Duration::from_secs(1))
            .expect("expected throttled persistence");
        assert_eq!(reason, crate::TerminalPersistenceReason::Throttle);
        assert_eq!(snapshot.id, "t");
        assert_eq!(snapshot.info.workspace_id, "w");
        assert!(snapshot.rendered.contains("ok"));
        owner.shutdown();
    }

    #[test]
    fn throttled_timer_with_missing_snapshot_does_not_report_persistence() {
        let (owner, persisted, _events) = owner(Duration::from_millis(20));
        owner.service().spawn_terminal("t", &input()).unwrap();
        owner.service().write("t", "x").unwrap();
        wait_until(|| owner.dispatcher().scheduler().is_pending("t"));
        owner.service().remove("t").unwrap();

        assert!(
            persisted.recv_timeout(Duration::from_millis(150)).is_err(),
            "missing snapshot must not reach the persistence callback"
        );
        owner.shutdown();
    }

    #[test]
    fn removal_cancels_the_timer_and_flushes_the_captured_snapshot() {
        let (owner, persisted, _events) = owner(Duration::from_secs(30));
        owner.service().spawn_terminal("t", &input()).unwrap();
        owner.service().write("t", "x").unwrap();
        wait_until(|| owner.service().render("t").as_deref() == Some("ok"));
        wait_until(|| owner.dispatcher().scheduler().is_pending("t"));
        let removal = owner.remove_terminal("t").unwrap().unwrap();
        assert!(removal.was_running);
        let (snapshot, reason) = persisted
            .recv_timeout(Duration::from_millis(500))
            .expect("expected removal flush");
        assert_eq!(reason, crate::TerminalPersistenceReason::Removal);
        assert_eq!(snapshot.id, "t");
        assert!(snapshot.rendered.contains("ok"));
        assert!(!owner.dispatcher().scheduler().is_pending("t"));
        owner.shutdown();
    }
}

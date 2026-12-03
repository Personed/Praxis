use modus_mcp_core::trust::Utf16Collator;
use std::{cmp::Ordering, ffi::CString, ptr::NonNull};

mod sys {
    use std::ffi::{c_char, c_void};

    unsafe extern "C" {
        pub fn modus_icu_ucol_open(locale: *const c_char, status: *mut i32) -> *mut c_void;
        pub fn modus_icu_ucol_strcoll(
            collator: *const c_void,
            left: *const u16,
            left_length: i32,
            right: *const u16,
            right_length: i32,
        ) -> i32;
        pub fn modus_icu_ucol_close(collator: *mut c_void);
        pub fn modus_icu_u_version(output: *mut u8);
    }
}

pub const REQUIRED_ICU_VERSION: [u8; 2] = [78, 3];

pub fn icu_version() -> [u8; 4] {
    let mut output = [0_u8; 4];
    unsafe { sys::modus_icu_u_version(output.as_mut_ptr()) };
    output
}

pub fn assert_required_icu_version() {
    let version = icu_version();
    assert_eq!(
        [version[0], version[1]],
        REQUIRED_ICU_VERSION,
        "modus-icu-collator requires exactly ICU4C 78.3"
    );
}

/// Validation-only ICU4C collator implementing the MCP collation boundary.
///
/// This type is deliberately not part of the production dependency graph. ICU
/// documents that a UCollator instance must not be shared across threads; the
/// raw pointer also makes this type neither Send nor Sync. Multi-threaded
/// validation must construct one collator per thread. Dropping the wrapper is
/// the only owner of `ucol_close`, and no raw ICU pointer escapes the safe API.
///
/// The UTF-16 slice API can represent lone surrogates for collation
/// measurement, but the broader canonical JSON contract still cannot represent
/// them through `serde_json`/Rust `String`; that remains a separate activation
/// blocker for arbitrary JavaScript input.
pub struct IcuUtf16Collator {
    rep: NonNull<std::ffi::c_void>,
}

impl IcuUtf16Collator {
    pub fn new(locale: &str) -> Result<Self, String> {
        assert_required_icu_version();
        let locale = CString::new(locale).map_err(|_| "locale contains NUL".to_string())?;
        let mut status = 0;
        let rep = unsafe { sys::modus_icu_ucol_open(locale.as_ptr(), &mut status) };
        let rep =
            NonNull::new(rep).ok_or_else(|| format!("ucol_open failed with status {status}"))?;
        if status > 0 {
            unsafe { sys::modus_icu_ucol_close(rep.as_ptr()) };
            return Err(format!("ucol_open failed with status {status}"));
        }
        Ok(Self { rep })
    }
}

impl Drop for IcuUtf16Collator {
    fn drop(&mut self) {
        unsafe { sys::modus_icu_ucol_close(self.rep.as_ptr()) };
    }
}

impl Utf16Collator for IcuUtf16Collator {
    fn compare_utf16_units(&self, left: &[u16], right: &[u16]) -> Ordering {
        assert!(left.len() <= i32::MAX as usize);
        assert!(right.len() <= i32::MAX as usize);
        let result = unsafe {
            sys::modus_icu_ucol_strcoll(
                self.rep.as_ptr(),
                left.as_ptr(),
                left.len() as i32,
                right.as_ptr(),
                right.len() as i32,
            )
        };
        result.cmp(&0)
    }
}

#[cfg(test)]
mod tests {
    use super::IcuUtf16Collator;
    use modus_mcp_core::trust::Utf16Collator;
    use std::{cmp::Ordering, thread};

    #[test]
    fn per_thread_collators_are_independent() {
        let mut handles = Vec::new();
        for _ in 0..4 {
            handles.push(thread::spawn(|| {
                let collator = IcuUtf16Collator::new("en-US").unwrap();
                assert_eq!(
                    collator.compare_utf16_units(&[u16::from(b'a')], &[u16::from(b'b')]),
                    Ordering::Less
                );
            }));
        }
        for handle in handles {
            handle.join().unwrap();
        }
    }
}

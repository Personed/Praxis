use std::{env, fs, path::Path};

fn main() {
    let prefix = env::var("MODUS_ICU4C_PREFIX").unwrap_or_else(|_| {
        panic!(
            "MODUS_ICU4C_PREFIX must point to the pinned static ICU4C 78.3 build; \
             system/dynamic ICU discovery is intentionally disabled"
        )
    });
    let include = Path::new(&prefix).join("include");
    let lib = Path::new(&prefix).join("lib");
    if !include.join("unicode/ucol.h").is_file() {
        panic!("MODUS_ICU4C_PREFIX does not contain include/unicode/ucol.h: {prefix}");
    }
    if !lib.is_dir() {
        panic!("MODUS_ICU4C_PREFIX does not contain lib/: {prefix}");
    }

    let version_header = include.join("unicode/uvernum.h");
    let version_text = fs::read_to_string(&version_header).unwrap_or_else(|error| {
        panic!(
            "cannot read ICU version header {}: {error}",
            version_header.display()
        )
    });
    if !version_text.contains("#define U_ICU_VERSION \"78.3\"") {
        panic!("MODUS_ICU4C_PREFIX must contain ICU4C exactly 78.3");
    }

    println!("cargo:rerun-if-env-changed=MODUS_ICU4C_PREFIX");
    cc::Build::new()
        .cpp(true)
        .std("c++17")
        .define("U_STATIC_IMPLEMENTATION", None)
        .include(&include)
        .file("native/icu_collator_shim.cpp")
        .compile("modus_icu_collator_shim");

    println!("cargo:rustc-link-search=native={}", lib.display());
    if cfg!(target_os = "windows") {
        for (library, archive_name) in [
            ("icuin", "icuin.lib"),
            ("icuuc", "icuuc.lib"),
            ("icudt", "icudt.lib"),
        ] {
            let archive = lib.join(archive_name);
            if !archive.is_file() {
                panic!("required static ICU archive missing: {}", archive.display());
            }
            println!("cargo:rustc-link-lib={library}");
        }
        println!("cargo:rustc-link-lib=advapi32");
    } else {
        for library in ["icui18n", "icuuc"] {
            let archive = lib.join(format!("lib{library}.a"));
            if !archive.is_file() {
                panic!("required static ICU archive missing: {}", archive.display());
            }
            println!("cargo:rustc-link-lib=static={library}");
        }
        let data = lib.join("libicudata.a");
        if !data.is_file() {
            panic!("required static ICU archive missing: {}", data.display());
        }
        println!("cargo:rustc-link-lib=static:+whole-archive,-bundle=icudata");
        if cfg!(target_vendor = "apple") {
            println!("cargo:rustc-link-lib=dylib=c++");
        } else {
            println!("cargo:rustc-link-lib=dylib=stdc++");
        }
    }
}

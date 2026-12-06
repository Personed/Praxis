use keyring::Entry;

fn main() {
    let mode = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "unspecified".into());
    let home = std::env::var("HOME").unwrap_or_else(|_| "<unset>".into());
    let service = "modus-ci-keychain-home-probe";
    let account = format!("home-{mode}");
    let result = (|| {
        let entry = Entry::new(service, &account).map_err(|error| error.to_string())?;
        entry
            .set_password("fixture-value")
            .map_err(|error| error.to_string())?;
        let readback = entry.get_password().map_err(|error| error.to_string())?;
        let _ = entry.delete_credential();
        if readback == "fixture-value" {
            Ok(())
        } else {
            Err("readback differed from fixture value".to_string())
        }
    })();
    match result {
        Ok(()) => println!("keychain-home-probe mode={mode} home={home} result=pass"),
        Err(error) => {
            println!("keychain-home-probe mode={mode} home={home} result=error error={error}");
            std::process::exit(2);
        }
    }
}

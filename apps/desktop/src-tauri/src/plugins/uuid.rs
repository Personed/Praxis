pub(crate) fn random_uuid() -> String {
  use rand::RngCore;
  let mut bytes = [0_u8; 16];
  rand::rng().fill_bytes(&mut bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  let hex = bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
  format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..])
}

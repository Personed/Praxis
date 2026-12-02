//! Incremental UTF-16 terminal input decoding contract.
//!
//! JavaScript terminal events are UTF-16 code-unit sequences and may split a
//! surrogate pair across events. Rust strings cannot contain those isolated
//! halves, so the live TypeScript boundary batches them before serde_json. This
//! pure implementation exists to keep the shared contract executable in Rust.

const REPLACEMENT_CHARACTER: char = '\u{fffd}';

fn is_high_surrogate(code: u16) -> bool {
    (0xd800..=0xdbff).contains(&code)
}

fn is_low_surrogate(code: u16) -> bool {
    (0xdc00..=0xdfff).contains(&code)
}

fn surrogate_pair(high: u16, low: u16) -> char {
    let scalar = 0x1_0000 + (((high as u32) - 0xd800) << 10) + ((low as u32) - 0xdc00);
    char::from_u32(scalar).expect("validated surrogate pair is a scalar")
}

#[derive(Debug, Default)]
pub struct TerminalInputCodec {
    pending_high_surrogate: Option<u16>,
}

impl TerminalInputCodec {
    /// Encode one UTF-16 event. Output may be empty when the event ends in a
    /// high surrogate whose low half has not arrived yet.
    pub fn encode_units(&mut self, data: &[u16]) -> String {
        let mut input = Vec::with_capacity(data.len() + 1);
        if let Some(high) = self.pending_high_surrogate.take() {
            input.push(high);
        }
        input.extend_from_slice(data);

        let mut output = String::new();
        let mut index = 0;
        while index < input.len() {
            let code = input[index];
            if is_high_surrogate(code) {
                if input.get(index + 1).copied().is_some_and(is_low_surrogate) {
                    output.push(surrogate_pair(code, input[index + 1]));
                    index += 2;
                    continue;
                }
                if index == input.len() - 1 {
                    self.pending_high_surrogate = Some(code);
                    break;
                }
                output.push(REPLACEMENT_CHARACTER);
                index += 1;
                continue;
            }
            if is_low_surrogate(code) {
                output.push(REPLACEMENT_CHARACTER);
            } else {
                output.push(char::from_u32(code as u32).expect("non-surrogate UTF-16 unit"));
            }
            index += 1;
        }
        output
    }

    /// Boundedly flush an incomplete trailing surrogate when the stream closes.
    pub fn flush(&mut self) -> &'static str {
        if self.pending_high_surrogate.take().is_some() {
            "�"
        } else {
            ""
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn units(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    #[test]
    fn batches_split_pairs_and_replaces_invalid_surrogates() {
        let mut codec = TerminalInputCodec::default();
        let mut first = units("echo RENDER_UNICODE_");
        first.push(0xd83d);
        assert_eq!(codec.encode_units(&first), "echo RENDER_UNICODE_");
        assert_eq!(codec.encode_units(&[0xde80]), "🚀");

        assert_eq!(codec.encode_units(&[0xd83d, b'x' as u16]), "�x");
        assert_eq!(codec.encode_units(&[0xde80]), "�");
        assert_eq!(codec.encode_units(&units("ascii\n")), "ascii\n");
    }
}

//! JSON values with JavaScript `JSON.parse` / `JSON.stringify` semantics, so
//! Rust rewrites of files owned by TypeScript code stay byte-identical: f64
//! numbers, UTF-16 strings (lone surrogates survive), and JS property order
//! (array-index keys ascending, then other keys in insertion order).

const MAX_DEPTH: usize = 512;

#[derive(Clone, Debug, PartialEq)]
pub enum JsValue {
  Null,
  Bool(bool),
  Number(f64),
  String(Vec<u16>),
  Array(Vec<JsValue>),
  Object(JsObject),
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct JsObject {
  entries: Vec<(Vec<u16>, JsValue)>,
}

impl JsObject {
  pub fn get(&self, key: &[u16]) -> Option<&JsValue> {
    self.entries.iter().find(|(name, _)| name == key).map(|(_, value)| value)
  }

  pub fn get_mut(&mut self, key: &[u16]) -> Option<&mut JsValue> {
    self.entries.iter_mut().find(|(name, _)| name == key).map(|(_, value)| value)
  }

  /// `object[key] = value`: an existing key keeps its position.
  pub fn set(&mut self, key: Vec<u16>, value: JsValue) {
    match self.get_mut(&key) {
      Some(slot) => *slot = value,
      None => self.entries.push((key, value)),
    }
  }

  /// `delete object[key]`.
  pub fn remove(&mut self, key: &[u16]) {
    self.entries.retain(|(name, _)| name != key);
  }

  pub fn values(&self) -> impl Iterator<Item = &JsValue> {
    self.entries.iter().map(|(_, value)| value)
  }
}

pub fn utf16(text: &str) -> Vec<u16> {
  text.encode_utf16().collect()
}

/// `JSON.parse` with V8's (Node 24) error messages.
pub fn parse(text: &str) -> Result<JsValue, String> {
  let mut parser = Parser { bytes: text.as_bytes(), text, position: 0 };
  parser.skip_whitespace();
  let value = parser.value(0)?;
  parser.skip_whitespace();
  if parser.position == parser.bytes.len() {
    Ok(value)
  } else {
    Err(parser.at("Unexpected non-whitespace character after JSON"))
  }
}

const UNEXPECTED_END: &str = "Unexpected end of JSON input";

struct Parser<'a> {
  bytes: &'a [u8],
  text: &'a str,
  position: usize,
}

impl Parser<'_> {
  fn peek(&self) -> Option<u8> {
    self.bytes.get(self.position).copied()
  }

  fn skip_whitespace(&mut self) {
    while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
      self.position += 1;
    }
  }

  /// `<message> at position P (line L column C)`, counted in UTF-16 units.
  fn at(&self, message: &str) -> String {
    let units: Vec<u16> = self.text[..self.position].encode_utf16().collect();
    let (mut line, mut line_start, mut index) = (1, 0, 0);
    while index < units.len() {
      if units[index] == 0x0D && units.get(index + 1) == Some(&0x0A) {
        index += 1;
      }
      if matches!(units[index], 0x0A | 0x0D) {
        line += 1;
        line_start = index + 1;
      }
      index += 1;
    }
    format!("{message} at position {} (line {line} column {})", units.len(), units.len() - line_start + 1)
  }

  fn unexpected_token(&self) -> String {
    if self.position >= self.bytes.len() {
      return UNEXPECTED_END.to_string();
    }
    if matches!(self.text, "NaN" | "Infinity" | "undefined" | "[object Object]") {
      return format!("\"{}\" is not valid JSON", self.text);
    }
    let source: Vec<u16> = self.text.encode_utf16().collect();
    let (position, length) = (self.text[..self.position].encode_utf16().count(), source.len());
    let slice = |start: usize, end: usize| String::from_utf16_lossy(&source[start..end.min(length)]);
    let context = if length <= 21 {
      format!("\"{}\" is not valid JSON", self.text)
    } else if position < 10 {
      format!("\"{}\"... is not valid JSON", slice(0, position + 10))
    } else if position < length - 10 {
      format!("...\"{}\"... is not valid JSON", slice(position - 10, position + 10))
    } else {
      format!("...\"{}\" is not valid JSON", slice(position - 10, length))
    };
    format!("Unexpected token '{}', {context}", slice(position, position + 1))
  }

  fn literal(&mut self, word: &str, value: JsValue) -> Result<JsValue, String> {
    let start = self.position;
    for (offset, expected) in word.bytes().enumerate().skip(1) {
      self.position = start + offset;
      match self.peek() {
        Some(byte) if byte == expected => {}
        None => return Err(UNEXPECTED_END.to_string()),
        Some(b'"') => return Err(self.at("Unexpected string in JSON")),
        Some(b'-' | b'0'..=b'9') => return Err(self.at("Unexpected number in JSON")),
        Some(_) => return Err(self.unexpected_token()),
      }
    }
    self.position = start + word.len();
    Ok(value)
  }

  fn value(&mut self, depth: usize) -> Result<JsValue, String> {
    if depth > MAX_DEPTH {
      return Err("Maximum call stack size exceeded".to_string());
    }
    match self.peek() {
      Some(b'{') => self.object(depth),
      Some(b'[') => self.array(depth),
      Some(b'"') => self.string().map(JsValue::String),
      Some(b't') => self.literal("true", JsValue::Bool(true)),
      Some(b'f') => self.literal("false", JsValue::Bool(false)),
      Some(b'n') => self.literal("null", JsValue::Null),
      Some(b'-' | b'0'..=b'9') => self.number(),
      _ => Err(self.unexpected_token()),
    }
  }

  fn digits(&mut self) -> usize {
    let start = self.position;
    while matches!(self.peek(), Some(b'0'..=b'9')) {
      self.position += 1;
    }
    self.position - start
  }

  fn number(&mut self) -> Result<JsValue, String> {
    let start = self.position;
    if self.peek() == Some(b'-') {
      self.position += 1;
      if !matches!(self.peek(), Some(b'0'..=b'9')) {
        return Err(self.at("No number after minus sign in JSON"));
      }
    }
    if self.peek() == Some(b'0') {
      self.position += 1;
      if matches!(self.peek(), Some(b'0'..=b'9')) {
        return Err(self.at("Unexpected number in JSON"));
      }
    } else {
      self.digits();
    }
    if self.peek() == Some(b'.') {
      self.position += 1;
      if self.digits() == 0 {
        return Err(self.at("Unterminated fractional number in JSON"));
      }
    }
    if matches!(self.peek(), Some(b'e' | b'E')) {
      self.position += 1;
      if matches!(self.peek(), Some(b'+' | b'-')) {
        self.position += 1;
      }
      if self.digits() == 0 {
        return Err(self.at("Exponent part is missing a number in JSON"));
      }
    }
    Ok(JsValue::Number(self.text[start..self.position].parse::<f64>().unwrap_or(f64::NAN)))
  }

  fn string(&mut self) -> Result<Vec<u16>, String> {
    self.position += 1;
    let mut units = Vec::new();
    loop {
      let Some(character) = self.text[self.position..].chars().next() else {
        return Err(self.at("Unterminated string in JSON"));
      };
      match character {
        '"' => {
          self.position += 1;
          return Ok(units);
        }
        '\\' => {
          self.position += 1;
          let Some(escape) = self.peek() else {
            return Err(UNEXPECTED_END.to_string());
          };
          let unit = match escape {
            b'"' => 0x22,
            b'\\' => 0x5C,
            b'/' => 0x2F,
            b'b' => 0x08,
            b'f' => 0x0C,
            b'n' => 0x0A,
            b'r' => 0x0D,
            b't' => 0x09,
            b'u' => {
              let mut unit = 0u16;
              for _ in 0..4 {
                self.position += 1;
                let Some(digit) = self.peek().and_then(|byte| char::from(byte).to_digit(16)) else {
                  return Err(self.at("Bad Unicode escape in JSON"));
                };
                unit = unit * 16 + digit as u16;
              }
              unit
            }
            _ => return Err(self.at("Bad escaped character in JSON")),
          };
          self.position += 1;
          units.push(unit);
        }
        '\u{0}'..='\u{1F}' => return Err(self.at("Bad control character in string literal in JSON")),
        other => {
          self.position += other.len_utf8();
          let mut buffer = [0u16; 2];
          units.extend_from_slice(other.encode_utf16(&mut buffer));
        }
      }
    }
  }

  fn array(&mut self, depth: usize) -> Result<JsValue, String> {
    self.position += 1;
    let mut items = Vec::new();
    self.skip_whitespace();
    if self.peek() == Some(b']') {
      self.position += 1;
      return Ok(JsValue::Array(items));
    }
    loop {
      items.push(self.value(depth + 1)?);
      self.skip_whitespace();
      match self.peek() {
        Some(b',') => {
          self.position += 1;
          self.skip_whitespace();
        }
        Some(b']') => {
          self.position += 1;
          return Ok(JsValue::Array(items));
        }
        _ => return Err(self.at("Expected ',' or ']' after array element in JSON")),
      }
    }
  }

  fn object(&mut self, depth: usize) -> Result<JsValue, String> {
    self.position += 1;
    let mut object = JsObject::default();
    self.skip_whitespace();
    match self.peek() {
      Some(b'}') => {
        self.position += 1;
        return Ok(JsValue::Object(object));
      }
      Some(b'"') => {}
      _ => return Err(self.at("Expected property name or '}' in JSON")),
    }
    loop {
      let key = self.string()?;
      self.skip_whitespace();
      if self.peek() != Some(b':') {
        return Err(self.at("Expected ':' after property name in JSON"));
      }
      self.position += 1;
      self.skip_whitespace();
      let value = self.value(depth + 1)?;
      object.set(key, value);
      self.skip_whitespace();
      match self.peek() {
        Some(b',') => {
          self.position += 1;
          self.skip_whitespace();
          if self.peek() != Some(b'"') {
            return Err(self.at("Expected double-quoted property name in JSON"));
          }
        }
        Some(b'}') => {
          self.position += 1;
          return Ok(JsValue::Object(object));
        }
        _ => return Err(self.at("Expected ',' or '}' after property value in JSON")),
      }
    }
  }
}

/// JavaScript `Number.prototype.toString()` for finite numbers.
pub fn number_to_string(number: f64) -> String {
  if number == 0.0 {
    return "0".to_string();
  }
  if number < 0.0 {
    return format!("-{}", number_to_string(-number));
  }
  let scientific = format!("{number:e}");
  let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
  let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
  let k = digits.len() as i32;
  let n = exponent.parse::<i32>().unwrap_or(0) + 1;
  if k <= n && n <= 21 {
    format!("{digits}{}", "0".repeat((n - k) as usize))
  } else if 0 < n && n <= 21 {
    format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
  } else if -6 < n && n <= 0 {
    format!("0.{}{digits}", "0".repeat((-n) as usize))
  } else {
    let sign = if n - 1 < 0 { '-' } else { '+' };
    let magnitude = (n - 1).abs();
    if k == 1 {
      format!("{digits}e{sign}{magnitude}")
    } else {
      format!("{}.{}e{sign}{magnitude}", &digits[..1], &digits[1..])
    }
  }
}

fn quote(units: &[u16], out: &mut String) {
  out.push('"');
  let mut index = 0;
  while index < units.len() {
    let unit = units[index];
    match unit {
      0x08 => out.push_str("\\b"),
      0x09 => out.push_str("\\t"),
      0x0A => out.push_str("\\n"),
      0x0C => out.push_str("\\f"),
      0x0D => out.push_str("\\r"),
      0x22 => out.push_str("\\\""),
      0x5C => out.push_str("\\\\"),
      0x00..=0x1F => out.push_str(&format!("\\u{unit:04x}")),
      0xD800..=0xDBFF if matches!(units.get(index + 1), Some(0xDC00..=0xDFFF)) => {
        let pair = [unit, units[index + 1]];
        out.extend(char::decode_utf16(pair).map(|character| character.unwrap_or('\u{FFFD}')));
        index += 1;
      }
      0xD800..=0xDFFF => out.push_str(&format!("\\u{unit:04x}")),
      _ => out.extend(char::decode_utf16([unit]).map(|character| character.unwrap_or('\u{FFFD}'))),
    }
    index += 1;
  }
  out.push('"');
}

/// ECMAScript array index (`CanonicalNumericIndexString` below 2^32 - 1).
fn array_index(key: &[u16]) -> Option<u64> {
  if key.is_empty() || key.len() > 10 || !key.iter().all(|unit| (0x30..=0x39).contains(unit)) {
    return None;
  }
  if key.len() > 1 && key[0] == 0x30 {
    return None;
  }
  let value = key.iter().fold(0u64, |value, unit| value * 10 + u64::from(unit - 0x30));
  (value < u64::from(u32::MAX)).then_some(value)
}

fn ordered_entries(object: &JsObject) -> Vec<&(Vec<u16>, JsValue)> {
  let mut indexed: Vec<_> = object.entries.iter().filter_map(|entry| array_index(&entry.0).map(|index| (index, entry))).collect();
  indexed.sort_by_key(|(index, _)| *index);
  indexed
    .into_iter()
    .map(|(_, entry)| entry)
    .chain(object.entries.iter().filter(|entry| array_index(&entry.0).is_none()))
    .collect()
}

fn write_value(value: &JsValue, level: usize, out: &mut String) {
  match value {
    JsValue::Null => out.push_str("null"),
    JsValue::Bool(flag) => out.push_str(if *flag { "true" } else { "false" }),
    JsValue::Number(number) if number.is_finite() => out.push_str(&number_to_string(*number)),
    JsValue::Number(_) => out.push_str("null"),
    JsValue::String(units) => quote(units, out),
    JsValue::Array(items) if items.is_empty() => out.push_str("[]"),
    JsValue::Array(items) => {
      out.push_str("[\n");
      for (index, item) in items.iter().enumerate() {
        if index > 0 {
          out.push_str(",\n");
        }
        out.push_str(&"  ".repeat(level + 1));
        write_value(item, level + 1, out);
      }
      out.push('\n');
      out.push_str(&"  ".repeat(level));
      out.push(']');
    }
    JsValue::Object(object) if object.entries.is_empty() => out.push_str("{}"),
    JsValue::Object(object) => {
      out.push_str("{\n");
      for (index, (key, item)) in ordered_entries(object).into_iter().enumerate() {
        if index > 0 {
          out.push_str(",\n");
        }
        out.push_str(&"  ".repeat(level + 1));
        quote(key, out);
        out.push_str(": ");
        write_value(item, level + 1, out);
      }
      out.push('\n');
      out.push_str(&"  ".repeat(level));
      out.push('}');
    }
  }
}

/// `JSON.stringify(value, null, 2)`.
pub fn stringify_pretty(value: &JsValue) -> String {
  let mut out = String::new();
  write_value(value, 0, &mut out);
  out
}

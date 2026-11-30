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

/// `JSON.parse`; `None` on any syntax error (or nesting beyond `MAX_DEPTH`).
pub fn parse(text: &str) -> Option<JsValue> {
  let mut parser = Parser { bytes: text.as_bytes(), text, position: 0 };
  parser.skip_whitespace();
  let value = parser.value(0)?;
  parser.skip_whitespace();
  (parser.position == parser.bytes.len()).then_some(value)
}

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

  fn literal(&mut self, word: &str, value: JsValue) -> Option<JsValue> {
    if self.text[self.position..].starts_with(word) {
      self.position += word.len();
      Some(value)
    } else {
      None
    }
  }

  fn value(&mut self, depth: usize) -> Option<JsValue> {
    if depth > MAX_DEPTH {
      return None;
    }
    match self.peek()? {
      b'{' => self.object(depth),
      b'[' => self.array(depth),
      b'"' => self.string().map(JsValue::String),
      b't' => self.literal("true", JsValue::Bool(true)),
      b'f' => self.literal("false", JsValue::Bool(false)),
      b'n' => self.literal("null", JsValue::Null),
      b'-' | b'0'..=b'9' => self.number(),
      _ => None,
    }
  }

  fn digits(&mut self) -> usize {
    let start = self.position;
    while matches!(self.peek(), Some(b'0'..=b'9')) {
      self.position += 1;
    }
    self.position - start
  }

  fn number(&mut self) -> Option<JsValue> {
    let start = self.position;
    if self.peek() == Some(b'-') {
      self.position += 1;
    }
    match self.peek()? {
      b'0' => self.position += 1,
      b'1'..=b'9' => {
        self.digits();
      }
      _ => return None,
    }
    if self.peek() == Some(b'.') {
      self.position += 1;
      if self.digits() == 0 {
        return None;
      }
    }
    if matches!(self.peek(), Some(b'e' | b'E')) {
      self.position += 1;
      if matches!(self.peek(), Some(b'+' | b'-')) {
        self.position += 1;
      }
      if self.digits() == 0 {
        return None;
      }
    }
    self.text[start..self.position].parse::<f64>().ok().map(JsValue::Number)
  }

  fn hex4(&mut self) -> Option<u16> {
    let digits = self.text.get(self.position..self.position + 4)?;
    if !digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
      return None;
    }
    self.position += 4;
    u16::from_str_radix(digits, 16).ok()
  }

  fn string(&mut self) -> Option<Vec<u16>> {
    self.position += 1;
    let mut units = Vec::new();
    loop {
      let character = self.text[self.position..].chars().next()?;
      self.position += character.len_utf8();
      match character {
        '"' => return Some(units),
        '\\' => {
          let escape = self.peek()?;
          self.position += 1;
          units.push(match escape {
            b'"' => 0x22,
            b'\\' => 0x5C,
            b'/' => 0x2F,
            b'b' => 0x08,
            b'f' => 0x0C,
            b'n' => 0x0A,
            b'r' => 0x0D,
            b't' => 0x09,
            b'u' => self.hex4()?,
            _ => return None,
          });
        }
        '\u{0}'..='\u{1F}' => return None,
        other => {
          let mut buffer = [0u16; 2];
          units.extend_from_slice(other.encode_utf16(&mut buffer));
        }
      }
    }
  }

  fn array(&mut self, depth: usize) -> Option<JsValue> {
    self.position += 1;
    let mut items = Vec::new();
    self.skip_whitespace();
    if self.peek() == Some(b']') {
      self.position += 1;
      return Some(JsValue::Array(items));
    }
    loop {
      self.skip_whitespace();
      items.push(self.value(depth + 1)?);
      self.skip_whitespace();
      match self.peek()? {
        b',' => self.position += 1,
        b']' => {
          self.position += 1;
          return Some(JsValue::Array(items));
        }
        _ => return None,
      }
    }
  }

  fn object(&mut self, depth: usize) -> Option<JsValue> {
    self.position += 1;
    let mut object = JsObject::default();
    self.skip_whitespace();
    if self.peek() == Some(b'}') {
      self.position += 1;
      return Some(JsValue::Object(object));
    }
    loop {
      self.skip_whitespace();
      if self.peek()? != b'"' {
        return None;
      }
      let key = self.string()?;
      self.skip_whitespace();
      if self.peek()? != b':' {
        return None;
      }
      self.position += 1;
      self.skip_whitespace();
      let value = self.value(depth + 1)?;
      object.set(key, value);
      self.skip_whitespace();
      match self.peek()? {
        b',' => self.position += 1,
        b'}' => {
          self.position += 1;
          return Some(JsValue::Object(object));
        }
        _ => return None,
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

(module
  (import "modus" "fs_read" (func $fs_read (param i32 i32 i32 i32) (result i32)))
  (memory (export "memory") 2)
  (data (i32.const 0) "/tmp/modus-l4-scope/inside.txt")
  (data (i32.const 31) "/tmp/modus-l4-scope/../modus-l4-outside.txt")
  (data (i32.const 66) "/tmp/modus-l4-scope/link.txt")
  (func (export "read_inside") (result i32)
    i32.const 0
    i32.const 30
    i32.const 1024
    i32.const 128
    call $fs_read)
  (func (export "read_dotdot_escape") (result i32)
    i32.const 31
    i32.const 43
    i32.const 1024
    i32.const 128
    call $fs_read)
  (func (export "read_symlink_escape") (result i32)
    i32.const 66
    i32.const 28
    i32.const 1024
    i32.const 128
    call $fs_read))

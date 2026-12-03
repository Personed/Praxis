#include <unicode/ucol.h>
#include <unicode/uversion.h>

#include <cstdint>

extern "C" {

void* modus_icu_ucol_open(const char* locale, int32_t* status) {
  UErrorCode icu_status = U_ZERO_ERROR;
  void* collator = reinterpret_cast<void*>(ucol_open(locale, &icu_status));
  *status = static_cast<int32_t>(icu_status);
  return collator;
}

int32_t modus_icu_ucol_strcoll(
    const void* collator,
    const uint16_t* left,
    int32_t left_length,
    const uint16_t* right,
    int32_t right_length) {
  const UChar* uleft = reinterpret_cast<const UChar*>(left);
  const UChar* uright = reinterpret_cast<const UChar*>(right);
  return static_cast<int32_t>(ucol_strcoll(
      reinterpret_cast<const UCollator*>(collator), uleft, left_length, uright, right_length));
}

void modus_icu_ucol_close(void* collator) {
  ucol_close(reinterpret_cast<UCollator*>(collator));
}

void modus_icu_u_version(uint8_t output[4]) {
  UVersionInfo version;
  u_getVersion(version);
  output[0] = static_cast<uint8_t>(version[0]);
  output[1] = static_cast<uint8_t>(version[1]);
  output[2] = static_cast<uint8_t>(version[2]);
  output[3] = static_cast<uint8_t>(version[3]);
}

}

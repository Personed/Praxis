export const rev003LinuxX64OwnerScope = Object.freeze({
  decision: "scoped to Linux x64 by owner decision; multiplatform documented out of scope",
  multiplatformSupport: false,
  debts: Object.freeze({
    windows: "Windows upstream first-run support remains a documented debt",
    macos: "macOS hosted runner insufficiency remains a documented debt",
  }),
  expansionRule: "future multiplatform expansion requires new full-profile proof",
});

export function validateRev003LinuxX64OwnerScope(value, errors, label = "platformScope") {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    errors.push(`${label}: object required`);
    return;
  }
  if (value.decision !== rev003LinuxX64OwnerScope.decision)
    errors.push(`${label}.decision must remain exactly Linux-x64 owner-scoped`);
  if (value.multiplatformSupport !== false)
    errors.push(`${label}.multiplatformSupport must remain false`);
  for (const key of ["windows", "macos"]) {
    if (value.debts?.[key] !== rev003LinuxX64OwnerScope.debts[key])
      errors.push(`${label}.debts.${key}: documented multiplatform debt missing`);
  }
  if (value.expansionRule !== rev003LinuxX64OwnerScope.expansionRule)
    errors.push(`${label}.expansionRule must require new full-profile proof`);
}

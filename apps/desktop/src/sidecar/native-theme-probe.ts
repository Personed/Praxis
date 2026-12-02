export function darkFromDarwinAppleInterfaceProbe(probe: {
  status: number | null;
  stdout: string;
  stderr: string;
  failedToLaunch: boolean;
}): boolean {
  if (probe.status === 0) {
    return probe.stdout.trim().startsWith("Dark");
  }
  if (
    !probe.failedToLaunch &&
    probe.stderr.includes("AppleInterfaceStyle") &&
    probe.stderr.includes("does not exist")
  ) {
    return false;
  }
  return true;
}

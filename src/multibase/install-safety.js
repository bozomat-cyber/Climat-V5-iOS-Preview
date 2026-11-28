export async function discardRejectedNewInstall(root, fileName, {
  existedBefore = false,
  verifiedOutput = false,
  installedRecord = false,
  onCleanupError = () => {}
} = {}) {
  if (existedBefore || verifiedOutput || installedRecord) return false;
  try {
    await root.removeEntry(fileName);
    return true;
  } catch (error) {
    if (error?.name === 'NotFoundError') return false;
    onCleanupError(error);
    return false;
  }
}

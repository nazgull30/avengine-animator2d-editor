// Schema versions the editor bridge can round-trip. Keep in step with the
// schema crate's SUPPORTED_SCHEMA_VERSIONS; a retarget import refuses any other
// version before it writes a revision.
export const SUPPORTED_SCHEMA_VERSIONS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9];

export const supportedSchemaVersion = (version: number): boolean =>
  SUPPORTED_SCHEMA_VERSIONS.includes(version);

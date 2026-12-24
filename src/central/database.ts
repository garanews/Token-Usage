export interface DatabaseClient {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: unknown[]
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
}

/** PostgreSQL jsonb rejects NUL characters and unpaired surrogates. */
export function toDatabaseJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "string"
      ? item.replaceAll("\0", "\uFFFD").replace(/\p{Surrogate}/gu, "\uFFFD")
      : item
  );
}

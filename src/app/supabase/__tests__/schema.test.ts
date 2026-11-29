import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const schema = readFileSync(
  new URL('../../../../supabase_schema.sql', import.meta.url),
  'utf8'
);

describe('Supabase schema', () => {
  it('scopes row identities by account so preset IDs can repeat across users', () => {
    expect(schema.match(/^\s+PRIMARY KEY \(user_id, id\)$/gm)).toHaveLength(3);
    expect(schema).not.toContain('id TEXT PRIMARY KEY');
  });

  it('checks the account id on both reads and writes', () => {
    expect(
      schema.match(/WITH CHECK \(auth\.uid\(\) = user_id\)/g)
    ).toHaveLength(3);
  });
});

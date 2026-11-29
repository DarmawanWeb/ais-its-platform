/** The methodology catalog of the central repository (docs/references, docs/METHODOLOGY.md). */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DOCS = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'docs',
);

export interface CatalogMethod {
  readonly id: string;
  readonly domain: string;
  readonly status: string;
  readonly referenceIds: readonly string[];
  readonly constants: readonly { readonly referenceIds: readonly string[] }[];
  readonly implementedBy: {
    readonly service: string;
    readonly module: string;
  } | null;
}

export const catalogMethods: readonly CatalogMethod[] = JSON.parse(
  readFileSync(join(DOCS, 'references', 'methods.json'), 'utf8'),
) as CatalogMethod[];

export const catalogReferenceIds: ReadonlySet<string> = new Set(
  (
    JSON.parse(
      readFileSync(join(DOCS, 'references', 'references.json'), 'utf8'),
    ) as { id: string }[]
  ).map((r) => r.id),
);

export const methodologyMarkdown: string = readFileSync(
  join(DOCS, 'METHODOLOGY.md'),
  'utf8',
);

export const methodById: ReadonlyMap<string, CatalogMethod> = new Map(
  catalogMethods.map((m) => [m.id, m]),
);

/**
 * The references a service must list for a method: those of the method and of
 * its constants, without duplicates (contracts `referencesOfMethod`).
 */
export function expectedReferenceIds(method: CatalogMethod): string[] {
  return [
    ...new Set([
      ...method.referenceIds,
      ...method.constants.flatMap((c) => c.referenceIds),
    ]),
  ].sort();
}

/** Whether METHODOLOGY.md documents the method (its anchor `<a id="…">`). */
export function documented(methodId: string): boolean {
  return methodologyMarkdown.includes(`<a id="${methodId}"></a>`);
}

import { readFileSync } from "fs";
import { join } from "path";

/**
 * A gql-fed response captured live (sources/reddit/__fixtures__/gql/), as
 * text. Tests only: it reads the file system. A bare name gets `.json`.
 */
export function loadGqlFixture(name: string): string {
  const file = /\.(json|html|txt)$/.test(name) ? name : `${name}.json`;
  return readFileSync(join(__dirname, "../../__fixtures__/gql", file), "utf8");
}

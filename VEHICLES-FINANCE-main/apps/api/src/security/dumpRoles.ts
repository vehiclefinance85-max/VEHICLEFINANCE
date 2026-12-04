// Prints the role -> permissions table as JSON for black-box security scripts.
import { ROLES, ROLE_PERMISSIONS } from "@vfe/shared";

process.stdout.write(JSON.stringify(Object.fromEntries(ROLES.map((r) => [r, [...ROLE_PERMISSIONS[r]].sort()])), null, 1));

export function hasTenantScope(scopes, requiredScope) {
  if (!Array.isArray(scopes) || typeof requiredScope !== "string" || !requiredScope) return false;
  if (scopes.includes("*")) return true;
  if (requiredScope.startsWith("tasks:") && scopes.includes("tasks:*")) return true;
  return scopes.includes(requiredScope);
}

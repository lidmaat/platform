// The way into src/modules/organization. Who the organization is: ./basics.ts; the settings page: ./settings.ts.
// Pages that read it more than once per request use the cached readers of ./request.ts (its own entry: it needs Next.js).

export { displayName, getOrganization, getRegional, type OrganizationBasics, organizationName } from "./basics";
export { getOrganizationSettings, type OrganizationSettingsView, updateOrganizationSettings } from "./settings";

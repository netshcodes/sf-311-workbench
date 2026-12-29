export const AUTH_ROUTES = {
  login: "/login",
  signup: "/signup",
  dispatch: "/dispatch",
  incidents: "/incidents",
  adminUsers: "/admin/users",
} as const;

export type AuthRoute = (typeof AUTH_ROUTES)[keyof typeof AUTH_ROUTES];

export function incidentDetailPath(id: string): string {
  return `${AUTH_ROUTES.incidents}/${encodeURIComponent(id)}`;
}

export const AUTH_ROUTES = {
  login: "/login",
  signup: "/signup",
  dispatch: "/dispatch",
} as const;

export type AuthRoute = (typeof AUTH_ROUTES)[keyof typeof AUTH_ROUTES];

import { sessionStore } from "../db/sessions";
import {
  createViewerUser,
  findUserByEmail,
  updateLastLogin,
} from "../db/users";
import { createSessionService } from "./session";
import { createAuthService } from "./service";

export const sessionService = createSessionService({ store: sessionStore });

export const authService = createAuthService({
  users: {
    findByEmail: findUserByEmail,
    createViewer: createViewerUser,
    updateLastLogin,
  },
  sessions: sessionService,
});

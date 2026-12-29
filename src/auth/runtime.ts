import { sessionStore } from "../db/sessions";
import { createSessionService } from "./session";

export const sessionService = createSessionService({ store: sessionStore });

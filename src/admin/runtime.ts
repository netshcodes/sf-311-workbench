import {
  listAdminUsers,
  revokeUserSessionsForAdmin,
  updateUserAccess,
} from "../db/adminUsers";
import { listRoleAudit } from "../db/roleAudit";
import { createAdminHttpHandlers } from "./http";

export const adminHttp = createAdminHttpHandlers({
  repo: {
    listAdminUsers,
    listRoleAudit,
    updateUserAccess,
    revokeUserSessions: revokeUserSessionsForAdmin,
  },
});

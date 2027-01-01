import {
  getIncidentDetail,
  listIncidentsInBbox,
  updateIncident,
} from "../db/incidents";
import { createIncidentHttpHandlers } from "./http";

export const incidentHttp = createIncidentHttpHandlers({
  repo: { listIncidentsInBbox, getIncidentDetail, updateIncident },
});

/** Data shared by the personal agenda, calendar import preview and editor. */
export type WorkspaceActor = {
  userId: string;
  issuer: string;
  subject: string;
  email: string;
  pilot: boolean;
};

export type PersonalDraft = {
  title: string;
  itemType: "activity" | "meal" | "lodging" | "transport" | "note";
  locationName?: string;
  notes?: string;
  timeZone: string;
  allDay: boolean;
  /** Timed events use instants; all-day events use inclusive literal dates. */
  startsAt?: string | null;
  endsAt?: string | null;
  date?: string;
  lastDate?: string;
};

export type WorkspaceParticipant = {
  id: string;
  email: string;
  status: "pending" | "accepted" | "declined" | "expired";
  role: "viewer" | "editor";
};

export type WorkspaceInvitation = {
  id: string;
  eventId: string;
  title: string;
  organizer: string;
  role: WorkspaceParticipant["role"];
  matched: boolean;
  date: string;
  lastDate: string;
  timeZone: string;
  startsAt: string | null;
  endsAt: string | null;
  allDay: boolean;
};

export type WorkspaceEvent = Required<PersonalDraft> & {
  id: string;
  revision: number;
  role: "owner" | "editor" | "viewer";
  source: "personal" | "trip";
  status: string;
  shared: boolean;
  endTimeZone: string;
  participants?: WorkspaceParticipant[];
  invitationId?: string;
  tripId?: string;
  tripName?: string;
  tripDate?: string;
  private?: boolean;
  /** Trip display metadata; a personal draft never carries these fields. */
  mapUrl?: string | null;
  isFlight?: boolean;
  departureLocationName?: string | null;
  departureMapUrl?: string | null;
  destinationLocationName?: string | null;
  destinationMapUrl?: string | null;
};

export type WorkspaceData = {
  pilot: boolean;
  events: WorkspaceEvent[];
  hidden: WorkspaceEvent[];
  invitations: WorkspaceInvitation[];
  trips: { id: string; name: string; startsOn: string; endsOn: string }[];
};

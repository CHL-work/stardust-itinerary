import type { CalendarSource } from "@/lib/calendar/import-contracts";

export type CalendarAdvice = {
  status: "checked" | "none" | "unavailable";
  model: string | null;
  matches: {
    title: string; date: string; startsAt: string | null; timeZone: string;
    locationName: string; reason: "same" | "changed";
  }[];
};
export type CalendarChoice = { source: CalendarSource; token: string };
export type CalendarListing = {
  choices: CalendarChoice[];
  more: boolean;
  unsupported: number;
  connection: "account" | "trip";
  generation?: string;
};
export type ReviewedImport = CalendarChoice & { advice: CalendarAdvice };

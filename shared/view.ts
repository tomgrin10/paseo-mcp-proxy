import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const listColumns = ["Name", "Who gets it", "Status", "Tools"] as const;
export type ListColumn = (typeof listColumns)[number];

// The MCPs page's own view choices, kept by the daemon so they survive a reload, an update and another device.
export const viewSettings = defineSettings({
  id: "view",
  scope: "host",
  version: 1,
  schema: z.object({
    sort: z
      .object({ column: z.enum(listColumns), descending: z.boolean() })
      .default({ column: "Name", descending: false }),
    // Compact keeps rows closed; Normal opens every row.
    compact: z.boolean().default(true),
    // The project or workspace the list shows, or "" for every MCP.
    place: z.string().default(""),
  }),
});
export type View = z.infer<typeof viewSettings.schema>;
export const defaultView: View = { sort: { column: "Name", descending: false }, compact: true, place: "" };

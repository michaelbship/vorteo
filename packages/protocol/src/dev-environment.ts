import { z } from "zod";

export const DevEnvironmentStatusSchema = z.object({
  state: z.enum(["not-installed", "active", "ignored", "removing", "removed"]),
  revision: z.string().min(1),
  environmentId: z.string().optional(),
  containerName: z.string().optional(),
  detail: z.string().optional(),
  recoveryImageId: z.string().optional(),
  activationPending: z.boolean().optional(),
});
export type DevEnvironmentStatus = z.infer<typeof DevEnvironmentStatusSchema>;

export const DevEnvironmentChangeSchema = z
  .strictObject({
    action: z.enum(["ignore", "resume", "remove", "retry"]),
    revision: z.string().min(1),
    confirmRemoval: z.literal(true).optional(),
  })
  .refine((input) => (input.action === "remove") === (input.confirmRemoval === true), {
    message: "Confirm removal only when permanently removing the Dev environment.",
  });
export type DevEnvironmentChange = z.infer<typeof DevEnvironmentChangeSchema>;

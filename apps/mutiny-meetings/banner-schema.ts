import { z } from "zod";

// Keep one contract for the host's live preview, room creation and guest display.
const text = (limit: number) =>
  z
    .string()
    .trim()
    .max(limit)
    .regex(/^[^\p{Cc}\p{Cf}]*$/u);
export const bannerSchema = z.object({
  title: text(40).min(1),
  tagline: text(70),
  accent: z.string().regex(/^#[0-9a-f]{6}$/i),
});

export const defaultBanner: z.infer<typeof bannerSchema> = {
  title: "Mutiny",
  tagline: "Meeting lobby",
  accent: "#d7f647",
};

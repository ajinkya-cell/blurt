import { blurtIcon } from "@/lib/icon-art";

export const size = { width: 64, height: 64 };
export const contentType = "image/png";

export default function Icon() {
  return blurtIcon(64, { rounded: true });
}

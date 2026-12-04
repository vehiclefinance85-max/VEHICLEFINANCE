import { GENDERS, GUARANTOR_ID_TYPES, ID_TYPES, PARTY_TYPES } from "@vfe/shared";

const lookup = (items: readonly { value: string; label: string }[], value: string | null | undefined): string =>
  value ? (items.find((i) => i.value === value)?.label ?? value) : "";

export const partyTypeLabel = (v: string | null | undefined): string => lookup(PARTY_TYPES, v);
export const genderLabel = (v: string | null | undefined): string => lookup(GENDERS, v);
export const idTypeLabel = (v: string | null | undefined): string => lookup(GUARANTOR_ID_TYPES, v) || lookup(ID_TYPES, v);

export const withBlank = (items: readonly { value: string; label: string }[], blankLabel = "Not provided") => [{ value: "", label: blankLabel }, ...items];

export const formatDate = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};

/** Aadhaar is shown in groups of four; other IDs as stored. */
export const formatIdValue = (type: string, value: string): string => (type === "aadhaar" && /^\d{12}$/.test(value) ? value.replace(/(\d{4})(?=\d)/g, "$1 ") : value);

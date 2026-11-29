"use client";

import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Edit3,
  FileText,
  HelpCircle,
  Lock,
  PhoneCall,
  Plus,
  Sparkles,
  Stethoscope,
  Trash2,
} from "lucide-react";
import {
  CANCER_TYPE_OPTIONS,
  FAMILY_RELATIVE_OPTIONS,
  REVIEW_WITH_CLINICIAN_VALUE,
  deriveCancerAndPedigreeAnswers,
  isReviewWithClinicianValue,
} from "@healthcare/shared-contracts";

interface PrepopulatedItem {
  question_key: string;
  answer_value: unknown;
  provenance: string;
  confidence_score: number | null;
  source_excerpt: string | null;
  domain: string;
  label_plain_english: string;
  helper_tooltip: string | null;
  input_type: string;
  data_source?: string;
  options_json: Array<{ value: string | number | boolean; label: string }>;
}

interface MobileQuestion {
  id: string;
  question_key: string;
  domain: string;
  label_plain_english: string;
  helper_tooltip: string | null;
  input_type: string;
  options_json: Array<{ value: string | number | boolean; label: string }>;
  data_source: string;
  is_knockout_gate: boolean;
  display_conditions: Record<string, unknown>;
  sort_order: number;
}

interface SessionPatient {
  id: string;
  first_name: string;
  last_name: string;
  dob: string;
  age: number;
  sex_at_birth: string;
  zip_code: string;
  phone: string;
}

interface PedigreeEntry {
  relation: string;
  degree: 1 | 2;
  cancer_type: string;
  age_at_diagnosis: number | null;
}

interface CardDecision {
  value: unknown;
  status: "PENDING" | "CONFIRMED" | "EDITED" | "REVIEW_CLINICIAN";
}

interface AppointmentSlot {
  slot_id: string;
  scheduled_start: string;
  scheduled_end: string;
  provider_display: string;
  modality: string;
}

interface ReceiptSnapshot {
  patient_id: string;
  workqueue_item_id: string | null;
  submitted_at: string;
  total_answered: number;
  height_display: string | null;
  weight_display: string | null;
  bmi_display: string | null;
  personal_cancer_summary: string;
  family_cancer_rows: Array<{ relation: string; cancer: string; age: string }>;
  family_cancer_none: boolean;
  clinician_review_items: string[];
}

function getRelativeLabel(value: string): string {
  const found = FAMILY_RELATIVE_OPTIONS.find((r) => r.value === value);
  return found ? found.label : value.replace(/_/g, " ");
}

function getCancerLabel(value: string): string {
  const found = CANCER_TYPE_OPTIONS.find((c) => c.value === value);
  return found ? found.label : value.replace(/_/g, " ");
}

function formatHeightInches(cm: number): string {
  const totalIn = Math.round(cm / 2.54);
  return `${Math.floor(totalIn / 12)}' ${totalIn % 12}"`;
}

function formatWeightLbs(kg: number): string {
  return `${Math.round(kg / 0.45359237)} lbs`;
}

function isMobileQuestionVisible(
  q: MobileQuestion,
  mergedAnswers: Record<string, unknown>,
  prepopKeys: ReadonlySet<string>,
): boolean {
  const cond = q.display_conditions ?? {};
  if (cond.auto_derived_from_parent === true) return false;
  if (q.data_source === "EHR_LAB" && !prepopKeys.has(q.question_key)) return false;

  if (cond.depends_on && typeof cond.depends_on === "object") {
    const derived = deriveCancerAndPedigreeAnswers(mergedAnswers);
    for (const [depKey, expected] of Object.entries(cond.depends_on as Record<string, unknown>)) {
      const actual = derived[depKey];
      if (Array.isArray(expected)) {
        if (!expected.includes(actual)) return false;
      } else if (actual !== expected) {
        return false;
      }
    }
  }
  return true;
}

export function MagicLinkReview({ token }: { token: string }) {
  // Transient state stays strictly in React memory; auth token lives in HttpOnly cookie only
  const [stage, setStage] = useState<"VERIFY" | "REVIEW" | "DONE">("VERIFY");
  const [dob, setDob] = useState("");
  const [zipCode, setZipCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [patient, setPatient] = useState<SessionPatient | null>(null);
  const [items, setItems] = useState<PrepopulatedItem[]>([]);
  const [questions, setQuestions] = useState<MobileQuestion[]>([]);
  const [decisions, setDecisions] = useState<Record<string, CardDecision>>({});
  const [freshAnswers, setFreshAnswers] = useState<Record<string, unknown>>({});
  const [showAdditionalQuestions, setShowAdditionalQuestions] = useState(false);

  // Layman's-term tooltip toggles (collapsed by default — opened via `?` button)
  const [openTooltips, setOpenTooltips] = useState<Record<string, boolean>>({});

  // Pre-populated card inline editor state
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<string>("");
  const [editFeet, setEditFeet] = useState<string>("5");
  const [editInches, setEditInches] = useState<string>("6");

  // Pedigree builder draft inputs (shared across mobile cards)
  const [pedRel, setPedRel] = useState<string>("mother");
  const [pedCancer, setPedCancer] = useState<string>("breast");
  const [pedAge, setPedAge] = useState<string>("");
  const [pedAgeUnsure, setPedAgeUnsure] = useState<boolean>(false);

  // Height/weight draft for fresh intake
  const [freshHeightFt, setFreshHeightFt] = useState<string>("");
  const [freshHeightIn, setFreshHeightIn] = useState<string>("0");
  const [freshWeightLbs, setFreshWeightLbs] = useState<string>("");

  // Stage 3: Preliminary Confirmation Receipt + Scheduling / Coordinator Callback
  const [receipt, setReceipt] = useState<ReceiptSnapshot | null>(null);
  const [scheduleMode, setScheduleMode] = useState<"APP" | "CALLBACK">("APP");
  const [slots, setSlots] = useState<AppointmentSlot[]>([]);
  const [selectedSlotId, setSelectedSlotId] = useState<string>("");
  const [bookedAppt, setBookedAppt] = useState<{
    scheduled_start: string;
    provider_display: string;
    modality: string;
  } | null>(null);
  const [callbackPhone, setCallbackPhone] = useState<string>("");
  const [callbackWindow, setCallbackWindow] = useState<
    "MORNING" | "AFTERNOON" | "EVENING" | "ANYTIME"
  >("ANYTIME");
  const [callbackNote, setCallbackNote] = useState<string>("");
  const [callbackConfirmed, setCallbackConfirmed] = useState<{
    reference_id: string;
    preferred_window: string;
  } | null>(null);
  const [scheduleBusy, setScheduleBusy] = useState(false);

  const prepopKeySet = useMemo(() => new Set(items.map((i) => i.question_key)), [items]);

  const mergedAnswers = useMemo(() => {
    const merged: Record<string, unknown> = { ...freshAnswers };
    for (const item of items) {
      const d = decisions[item.question_key];
      merged[item.question_key] = d ? d.value : item.answer_value;
    }
    return merged;
  }, [items, decisions, freshAnswers]);

  const visibleFreshQuestions = useMemo(() => {
    return questions.filter((q) => {
      if (prepopKeySet.has(q.question_key)) return false;
      return isMobileQuestionVisible(q, mergedAnswers, prepopKeySet);
    });
  }, [questions, prepopKeySet, mergedAnswers]);

  const visibleFreshByDomain = useMemo(() => {
    const groups = new Map<string, MobileQuestion[]>();
    for (const q of visibleFreshQuestions) {
      const list = groups.get(q.domain) ?? [];
      list.push(q);
      groups.set(q.domain, list);
    }
    return Array.from(groups.entries());
  }, [visibleFreshQuestions]);

  function toggleTooltip(key: string) {
    setOpenTooltips((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function openEditor(item: PrepopulatedItem, currentValue: unknown) {
    if (editingKey === item.question_key) {
      setEditingKey(null);
      return;
    }
    setEditingKey(item.question_key);
    if (item.question_key === "height_cm") {
      const cm = typeof currentValue === "number" && currentValue > 0 ? currentValue : 167.6;
      const totalIn = Math.round(cm / 2.54);
      setEditFeet(String(Math.floor(totalIn / 12)));
      setEditInches(String(totalIn % 12));
    } else if (item.question_key === "weight_kg") {
      const kg = typeof currentValue === "number" && currentValue > 0 ? currentValue : 72.6;
      setEditDraft(String(Math.round(kg / 0.45359237)));
    } else if (!isReviewWithClinicianValue(currentValue)) {
      setEditDraft(
        currentValue === null || currentValue === undefined ? "" : String(currentValue),
      );
    } else {
      setEditDraft("");
    }
  }

  function saveEditor(item: PrepopulatedItem) {
    let nextVal: unknown = editDraft;
    if (item.question_key === "height_cm") {
      const ft = Number(editFeet) || 0;
      const inch = Number(editInches) || 0;
      nextVal = Math.round((ft * 12 + inch) * 2.54 * 10) / 10;
    } else if (item.question_key === "weight_kg") {
      const lbs = Number(editDraft);
      if (Number.isNaN(lbs) || lbs <= 0) return;
      nextVal = Math.round(lbs * 0.45359237 * 10) / 10;
    } else if (item.input_type === "number") {
      if (editDraft.trim() === "") return;
      const num = Number(editDraft);
      if (Number.isNaN(num)) return;
      nextVal = num;
    }

    const sameAsOriginal = JSON.stringify(nextVal) === JSON.stringify(item.answer_value);
    setDecisions((prev) => ({
      ...prev,
      [item.question_key]: {
        value: nextVal,
        status: sameAsOriginal ? "CONFIRMED" : "EDITED",
      },
    }));
    setEditingKey(null);
  }

  async function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const verifyRes = await fetch("/api/magic-link/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, dob, zip_code: zipCode.trim() }),
      });
      const verifyData = (await verifyRes.json()) as { verified?: boolean; error?: string };
      if (!verifyRes.ok || !verifyData.verified) {
        throw new Error(verifyData.error ?? "Identity verification failed");
      }

      const sessRes = await fetch("/api/magic-link/session", { cache: "no-store" });
      const sessData = (await sessRes.json()) as {
        patient?: SessionPatient;
        has_prepopulated_data?: boolean;
        items?: PrepopulatedItem[];
        questions?: MobileQuestion[];
        error?: string;
      };
      if (!sessRes.ok || !sessData.items) {
        throw new Error(sessData.error ?? "Unable to load your health check-in session");
      }

      const initDecisions: Record<string, CardDecision> = {};
      for (const item of sessData.items) {
        initDecisions[item.question_key] = { value: item.answer_value, status: "PENDING" };
      }
      setPatient(sessData.patient ?? null);
      setCallbackPhone(sessData.patient?.phone ?? "");
      setItems(sessData.items);
      setQuestions(sessData.questions ?? []);
      setDecisions(initDecisions);
      setShowAdditionalQuestions(sessData.items.length === 0);
      setStage("REVIEW");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed");
    } finally {
      setBusy(false);
    }
  }

  function formatDisplayValue(item: PrepopulatedItem, value: unknown): string {
    if (isReviewWithClinicianValue(value)) {
      return "Flagged to review with clinician";
    }
    if (item.question_key === "height_cm" && typeof value === "number" && value > 0) {
      return formatHeightInches(value);
    }
    if (item.question_key === "weight_kg" && typeof value === "number" && value > 0) {
      return formatWeightLbs(value);
    }
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if (item.input_type === "pedigree_array" && Array.isArray(value)) {
      if (value.length === 0) return "None listed";
      return (value as PedigreeEntry[])
        .map(
          (row) =>
            `${getRelativeLabel(row.relation)} — ${getCancerLabel(row.cancer_type)}${
              row.age_at_diagnosis ? ` (age ${row.age_at_diagnosis})` : ""
            }`,
        )
        .join("; ");
    }
    if (item.input_type === "multiselect" && Array.isArray(value)) {
      if (value.length === 0) return "None selected";
      return value.map((v) => getCancerLabel(String(v))).join(", ");
    }
    if (item.input_type === "select" && Array.isArray(item.options_json)) {
      const match = item.options_json.find((o) => o.value === value);
      if (match) return match.label;
    }
    return String(value ?? "");
  }

  function setFreshAnswer(questionKey: string, value: unknown) {
    setFreshAnswers((prev) => ({ ...prev, [questionKey]: value }));
  }

  function toggleMultiselectChip(
    current: unknown,
    chipValue: string,
    onChange: (next: string[]) => void,
  ) {
    const arr = Array.isArray(current) ? current.map(String) : [];
    const exists = arr.includes(chipValue);
    onChange(exists ? arr.filter((v) => v !== chipValue) : [...arr, chipValue]);
  }

  function addPedigreeEntry(current: unknown, onChange: (next: PedigreeEntry[]) => void) {
    const existing = Array.isArray(current) ? (current as PedigreeEntry[]) : [];
    const relMeta = FAMILY_RELATIVE_OPTIONS.find((r) => r.value === pedRel);
    const parsedAge = pedAgeUnsure || pedAge.trim() === "" ? null : Number(pedAge);
    const entry: PedigreeEntry = {
      relation: pedRel,
      degree: relMeta?.degree ?? 1,
      cancer_type: pedCancer,
      age_at_diagnosis:
        parsedAge !== null && Number.isFinite(parsedAge) && parsedAge > 0 ? parsedAge : null,
    };
    onChange([...existing, entry]);
    setPedAge("");
    setPedAgeUnsure(false);
  }

  const reviewedCount = items.filter((i) => decisions[i.question_key]?.status !== "PENDING").length;
  const freshAnsweredCount = Object.entries(freshAnswers).filter(
    ([, v]) => v !== undefined && v !== null && v !== "",
  ).length;
  const allPrepopReviewed = items.length === 0 || reviewedCount === items.length;
  const canSubmit =
    items.length > 0 ? allPrepopReviewed : freshAnsweredCount > 0;

  async function loadAppointmentSlots() {
    try {
      const res = await fetch("/api/appointments/slots", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { slots?: AppointmentSlot[] };
      if (Array.isArray(data.slots)) {
        setSlots(data.slots);
        if (data.slots[0]) setSelectedSlotId(data.slots[0].slot_id);
      }
    } catch {
      // Non-fatal — user can still request a coordinator callback
    }
  }

  async function handleSubmitConfirmations() {
    setError(null);
    setBusy(true);
    try {
      const confirmations: Array<{
        question_key: string;
        answer_value: unknown;
        confirmed_as_parsed: boolean;
      }> = [];

      // 1. All pre-populated items
      for (const item of items) {
        const d = decisions[item.question_key];
        const finalValue = d ? d.value : item.answer_value;
        const matchesOriginalAi = JSON.stringify(finalValue) === JSON.stringify(item.answer_value);
        confirmations.push({
          question_key: item.question_key,
          answer_value: finalValue,
          confirmed_as_parsed:
            matchesOriginalAi && d?.status !== "EDITED" && d?.status !== "REVIEW_CLINICIAN",
        });
      }

      // 2. All newly answered fresh mobile intake questions
      for (const [key, val] of Object.entries(freshAnswers)) {
        if (prepopKeySet.has(key)) continue;
        if (val === undefined || val === null || val === "") continue;
        confirmations.push({
          question_key: key,
          answer_value: val,
          confirmed_as_parsed: false,
        });
      }

      if (confirmations.length === 0) {
        setError("Please answer or confirm at least one question before submitting.");
        setBusy(false);
        return;
      }

      // Build Preliminary Confirmation Receipt snapshot BEFORE clearing PHI state
      const labelMap = new Map<string, string>();
      for (const item of items) labelMap.set(item.question_key, item.label_plain_english);
      for (const q of questions) labelMap.set(q.question_key, q.label_plain_english);

      const finalMap: Record<string, unknown> = {};
      for (const c of confirmations) finalMap[c.question_key] = c.answer_value;

      const hCm = typeof finalMap.height_cm === "number" ? finalMap.height_cm : null;
      const wKg = typeof finalMap.weight_kg === "number" ? finalMap.weight_kg : null;
      const bmiVal =
        hCm && hCm > 0 && wKg && wKg > 0 ? Math.round((wKg / (hCm / 100) ** 2) * 10) / 10 : null;

      let personalCancerSummary = "None reported";
      if (isReviewWithClinicianValue(finalMap.has_any_personal_cancer_history)) {
        personalCancerSummary = "Flagged to review with clinician";
      } else if (finalMap.has_any_personal_cancer_history === true) {
        const selected = Array.isArray(finalMap.personal_cancer_types_selected)
          ? (finalMap.personal_cancer_types_selected as string[]).map(getCancerLabel)
          : [];
        const activeNote =
          finalMap.has_active_cancer === true ? " (currently undergoing treatment / active)" : "";
        personalCancerSummary =
          selected.length > 0
            ? `${selected.join(", ")}${activeNote}`
            : `Personal cancer history reported${activeNote}`;
      }

      const rawPedigree = Array.isArray(finalMap.family_cancer_pedigree)
        ? (finalMap.family_cancer_pedigree as PedigreeEntry[])
        : [];
      const familyRows = rawPedigree.map((r) => ({
        relation: getRelativeLabel(r.relation),
        cancer: getCancerLabel(r.cancer_type),
        age: r.age_at_diagnosis ? `Age ${r.age_at_diagnosis}` : "Age unsure",
      }));

      const clinicianReviewLabels = confirmations
        .filter((c) => isReviewWithClinicianValue(c.answer_value))
        .map((c) => labelMap.get(c.question_key) ?? c.question_key);

      const res = await fetch("/api/magic-link/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirmations }),
      });
      const data = (await res.json()) as {
        completed?: boolean;
        patient_id?: string;
        workqueue_item_id?: string | null;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? "Submission failed");

      setReceipt({
        patient_id: data.patient_id ?? patient?.id ?? "",
        workqueue_item_id: data.workqueue_item_id ?? null,
        submitted_at: new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
        total_answered: confirmations.length,
        height_display: hCm ? formatHeightInches(hCm) : null,
        weight_display: wKg ? formatWeightLbs(wKg) : null,
        bmi_display: bmiVal ? `${bmiVal} kg/m²` : null,
        personal_cancer_summary: personalCancerSummary,
        family_cancer_rows: familyRows,
        family_cancer_none:
          familyRows.length === 0 &&
          finalMap.has_any_family_cancer_history !== true &&
          !isReviewWithClinicianValue(finalMap.has_any_family_cancer_history),
        clinician_review_items: clinicianReviewLabels,
      });

      // Immediately wipe raw form/PHI arrays from React memory
      setItems([]);
      setQuestions([]);
      setDecisions({});
      setFreshAnswers({});
      setStage("DONE");

      void loadAppointmentSlots();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to complete check-in");
    } finally {
      setBusy(false);
    }
  }

  async function handleBookAppointment() {
    if (!receipt || !selectedSlotId) return;
    const slot = slots.find((s) => s.slot_id === selectedSlotId);
    if (!slot) return;
    setScheduleBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/appointments/book", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          patient_id: receipt.patient_id,
          workqueue_item_id: receipt.workqueue_item_id,
          scheduled_start: slot.scheduled_start,
          scheduled_end: slot.scheduled_end,
          visit_type: "RISK_REVIEW_CONSULT",
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Unable to book appointment");
      setBookedAppt({
        scheduled_start: slot.scheduled_start,
        provider_display: slot.provider_display,
        modality: slot.modality,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Booking failed");
    } finally {
      setScheduleBusy(false);
    }
  }

  async function handleRequestCallback(e: React.FormEvent) {
    e.preventDefault();
    if (!receipt || callbackPhone.trim().length < 7) {
      setError("Please enter a valid callback phone number.");
      return;
    }
    setScheduleBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/appointments/callback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          patient_id: receipt.patient_id,
          workqueue_item_id: receipt.workqueue_item_id,
          callback_phone: callbackPhone.trim(),
          preferred_window: callbackWindow,
          notes: callbackNote.trim() || undefined,
        }),
      });
      const data = (await res.json()) as {
        reference_id?: string;
        preferred_window?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? "Unable to request coordinator callback");
      setCallbackConfirmed({
        reference_id: data.reference_id ?? "CB-CONFIRMED",
        preferred_window: data.preferred_window ?? callbackWindow,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Callback request failed");
    } finally {
      setScheduleBusy(false);
    }
  }

  function renderPedigreeEditor(
    value: unknown,
    onChange: (next: PedigreeEntry[]) => void,
  ) {
    const rows = Array.isArray(value) ? (value as PedigreeEntry[]) : [];
    const derived = deriveCancerAndPedigreeAnswers({ family_cancer_pedigree: rows });
    const autoSummaryParts: string[] = [];
    if (typeof derived.first_degree_breast_cancer_count === "number" && derived.first_degree_breast_cancer_count > 0) {
      autoSummaryParts.push(`${derived.first_degree_breast_cancer_count} first-degree breast`);
    }
    if (typeof derived.first_degree_crc_count === "number" && derived.first_degree_crc_count > 0) {
      autoSummaryParts.push(`${derived.first_degree_crc_count} first-degree colon/rectal`);
    }
    if (typeof derived.first_degree_ovarian_cancer_count === "number" && derived.first_degree_ovarian_cancer_count > 0) {
      autoSummaryParts.push(`${derived.first_degree_ovarian_cancer_count} first-degree ovarian`);
    }
    if (typeof derived.first_degree_prostate_cancer_count === "number" && derived.first_degree_prostate_cancer_count > 0) {
      autoSummaryParts.push(`${derived.first_degree_prostate_cancer_count} first-degree prostate`);
    }
    if (typeof derived.first_degree_pancreatic_cancer_count === "number" && derived.first_degree_pancreatic_cancer_count > 0) {
      autoSummaryParts.push(`${derived.first_degree_pancreatic_cancer_count} first-degree pancreatic`);
    }
    if (typeof derived.youngest_family_breast_cancer_age === "number") {
      autoSummaryParts.push(`youngest breast age ${derived.youngest_family_breast_cancer_age}`);
    }
    if (typeof derived.youngest_family_crc_age === "number") {
      autoSummaryParts.push(`youngest colon age ${derived.youngest_family_crc_age}`);
    }
    if (typeof derived.family_cancer_generations_affected === "number" && derived.family_cancer_generations_affected > 0) {
      autoSummaryParts.push(`${derived.family_cancer_generations_affected} generation(s)`);
    }

    return (
      <div className="space-y-3">
        {rows.length > 0 && (
          <ul className="space-y-1.5">
            {rows.map((r, idx) => (
              <li
                key={`${r.relation}-${r.cancer_type}-${idx}`}
                className="flex items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50/50 px-3 py-2 text-xs"
              >
                <span className="text-slate-800">
                  <strong>{getRelativeLabel(r.relation)}</strong> &middot;{" "}
                  {getCancerLabel(r.cancer_type)}
                  {r.age_at_diagnosis ? ` · Age ${r.age_at_diagnosis}` : " · Age unsure"}
                </span>
                <button
                  type="button"
                  aria-label="Remove relative"
                  onClick={() => onChange(rows.filter((_, i) => i !== idx))}
                  className="text-slate-400 hover:text-rose-600 p-1 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {autoSummaryParts.length > 0 && (
          <div className="rounded-lg bg-sky-50 border border-sky-200 px-3 py-2 text-[11px] text-sky-900">
            <strong>Auto-filled for you:</strong> {autoSummaryParts.join(" · ")} (we won&apos;t ask
            these again).
          </div>
        )}

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2.5">
          <div className="grid grid-cols-1 gap-2">
            <label className="text-[11px] font-medium text-slate-600 space-y-1">
              <span>Relative</span>
              <select
                value={pedRel}
                onChange={(e) => setPedRel(e.target.value)}
                className="w-full h-10 rounded-lg border border-slate-300 bg-white px-2.5 text-sm"
              >
                {FAMILY_RELATIVE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-[11px] font-medium text-slate-600 space-y-1">
              <span>Type of Cancer</span>
              <select
                value={pedCancer}
                onChange={(e) => setPedCancer(e.target.value)}
                className="w-full h-10 rounded-lg border border-slate-300 bg-white px-2.5 text-sm"
              >
                {CANCER_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-end gap-2">
              <label className="flex-1 text-[11px] font-medium text-slate-600 space-y-1">
                <span>Age at Diagnosis</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={110}
                  disabled={pedAgeUnsure}
                  placeholder="e.g., 52"
                  value={pedAgeUnsure ? "" : pedAge}
                  onChange={(e) => setPedAge(e.target.value)}
                  className="w-full h-10 rounded-lg border border-slate-300 bg-white px-2.5 text-sm disabled:bg-slate-100"
                />
              </label>
              <label className="flex items-center gap-1.5 h-10 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-700 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={pedAgeUnsure}
                  onChange={(e) => setPedAgeUnsure(e.target.checked)}
                  className="accent-[var(--teal)]"
                />
                Unsure
              </label>
            </div>
          </div>

          <button
            type="button"
            onClick={() => addPedigreeEntry(value, onChange)}
            className="w-full h-10 rounded-lg bg-[var(--navy)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer hover:opacity-95"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Relative
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen mx-auto max-w-md px-4 py-6 flex flex-col gap-5">
      <header className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
        <img
          src="/brand/radmanagement-logo-light.png"
          alt="RadManagement LLC"
          className="h-8 w-auto object-contain"
        />
        {stage === "REVIEW" ? (
          <span className="text-xs font-mono font-semibold bg-[var(--teal-soft)] text-[var(--navy)] px-2.5 py-1 rounded-full shrink-0">
            {items.length > 0
              ? `${reviewedCount}/${items.length} reviewed`
              : `${freshAnsweredCount} answered`}
          </span>
        ) : stage === "DONE" ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-800 bg-teal-50 px-2.5 py-1 rounded-full border border-teal-200">
            <ClipboardCheck className="h-3 w-3" /> Receipt
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--teal-dark)]">
            <Lock className="h-3 w-3" /> Private Link
          </span>
        )}
      </header>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900 flex items-start gap-2"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-700" />
          <span>{error}</span>
        </div>
      )}

      {/* STAGE 1: DOB + ZIP Verification Gate + Patient Release */}
      {stage === "VERIFY" && (
        <form
          onSubmit={(e) => void handleVerify(e)}
          className="rounded-2xl border border-[var(--border)] bg-white p-5 shadow-xs space-y-4"
        >
          <div className="space-y-1">
            <h1 className="text-lg font-semibold tracking-tight">Verify Your Identity</h1>
            <p className="text-xs text-[var(--muted)] leading-relaxed">
              Enter your date of birth and ZIP code to unlock your private health check-in.
            </p>
          </div>

          <div className="rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-[11px] text-rose-950 space-y-1">
            <p className="font-bold flex items-center gap-1.5 text-rose-900">
              <AlertTriangle className="h-3.5 w-3.5 text-rose-700 shrink-0" />
              Not for Medical Emergencies — Call 911 for Acute Symptoms
            </p>
            <p className="leading-relaxed">
              If you are experiencing sudden severe chest/back pain, worst-ever headache, shortness
              of breath, sudden weakness, or any acute emergency, <strong>call 911</strong> or go to
              the nearest Emergency Room immediately.
            </p>
          </div>

          <label className="block space-y-1 text-xs font-medium">
            <span>Date of Birth</span>
            <input
              id="magic-dob-input"
              type="date"
              required
              value={dob}
              onChange={(e) => setDob(e.target.value)}
              className="w-full h-12 rounded-xl border border-slate-300 px-3.5 text-base"
            />
          </label>

          <label className="block space-y-1 text-xs font-medium">
            <span>5-Digit ZIP Code</span>
            <input
              id="magic-zip-input"
              type="text"
              inputMode="numeric"
              required
              maxLength={10}
              placeholder="e.g., 10021"
              value={zipCode}
              onChange={(e) => setZipCode(e.target.value)}
              className="w-full h-12 rounded-xl border border-slate-300 px-3.5 text-base font-mono"
            />
          </label>

          <label className="flex items-start gap-2.5 rounded-xl border border-[var(--border)] bg-slate-50/80 p-3 text-[11px] text-slate-700 leading-relaxed cursor-pointer">
            <input
              id="magic-release-checkbox"
              type="checkbox"
              required
              defaultChecked={false}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-[var(--navy)] shrink-0"
            />
            <span>
              I agree to share my health information with <strong>RadManagement LLC</strong> and its
              participating healthcare partners. I understand all responses are reviewed and
              verified by licensed clinicians before any recommendations are made.
            </span>
          </label>

          <button
            id="verify-magic-link-btn"
            type="submit"
            disabled={busy}
            className="w-full h-12 rounded-xl bg-[var(--teal)] text-white text-sm font-semibold hover:bg-[var(--teal-dark)] disabled:opacity-50 cursor-pointer"
          >
            {busy ? "Verifying..." : "Agree & Unlock Check-In"}
          </button>

          <p className="text-[11px] text-center text-[var(--muted)]">
            Protected by HIPAA-compliant short-lived HttpOnly session &middot; Nothing is stored on
            your device.
          </p>
        </form>
      )}

      {/* STAGE 2: Pre-Populated Review & Confirm + Fresh Mobile Intake */}
      {stage === "REVIEW" && (
        <div className="space-y-4 pb-8">
          {patient && (
            <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 flex items-center justify-between text-xs">
              <div>
                <p className="font-semibold text-[var(--navy)]">
                  {patient.first_name} {patient.last_name}
                </p>
                <p className="text-[11px] text-slate-500">
                  {patient.sex_at_birth} &middot; Age {patient.age} &middot; ZIP {patient.zip_code}
                </p>
              </div>
              <span
                className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                  items.length > 0
                    ? "bg-teal-50 text-teal-800 border border-teal-200"
                    : "bg-sky-50 text-sky-800 border border-sky-200"
                }`}
              >
                {items.length > 0 ? "Pre-Populated" : "Fresh Intake"}
              </span>
            </div>
          )}

          {/* SECTION A: Pre-Populated Records (when available) */}
          {items.length > 0 && (
            <div className="space-y-3.5">
              <div>
                <h1 className="text-lg font-semibold tracking-tight">Review &amp; Confirm</h1>
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  Tap <strong>Confirm</strong> if accurate, <strong>Edit</strong> to change, or{" "}
                  <strong>Review with clinician</strong> if you&apos;re unsure. Tap{" "}
                  <span className="font-semibold">?</span> for plain-English help.
                </p>
              </div>

              {items.map((item) => {
                const decision = decisions[item.question_key] ?? {
                  value: item.answer_value,
                  status: "PENDING",
                };
                const isEditing = editingKey === item.question_key;
                const isEdited = decision.status === "EDITED";
                const isClinicianReview = decision.status === "REVIEW_CLINICIAN";
                const tooltipOpen = Boolean(openTooltips[item.question_key]);
                const confPct =
                  item.confidence_score !== null ? Math.round(item.confidence_score * 100) : null;

                return (
                  <div
                    key={item.question_key}
                    data-question-key={item.question_key}
                    className={`rounded-2xl border bg-white p-4 shadow-xs space-y-3 transition-colors ${
                      decision.status === "CONFIRMED"
                        ? "border-teal-300 bg-teal-50/20"
                        : isEdited
                          ? "border-sky-300 bg-sky-50/20"
                          : isClinicianReview
                            ? "border-amber-300 bg-amber-50/30"
                            : "border-[var(--border)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-teal-800 bg-[var(--teal-soft)] px-2 py-0.5 rounded">
                        {item.domain}
                      </span>
                      {isClinicianReview ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-900 bg-amber-100 px-2 py-0.5 rounded-full">
                          <Stethoscope className="h-3 w-3" /> Review w/ Clinician
                        </span>
                      ) : isEdited ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-800 bg-sky-100 px-2 py-0.5 rounded-full">
                          Edited by you
                        </span>
                      ) : confPct !== null ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-slate-600 font-mono">
                          <Sparkles className="h-3 w-3 text-teal-700" />
                          {item.data_source === "EHR_LAB" ? "Lab/Record" : `${confPct}% match`}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-medium text-slate-900 leading-snug">
                        {item.label_plain_english}
                      </p>
                      {item.helper_tooltip && (
                        <button
                          type="button"
                          aria-label={`Explain ${item.label_plain_english}`}
                          aria-expanded={tooltipOpen}
                          onClick={() => toggleTooltip(item.question_key)}
                          className={`shrink-0 h-7 w-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                            tooltipOpen
                              ? "bg-[var(--teal)] text-white"
                              : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                          }`}
                        >
                          <HelpCircle className="h-4 w-4" />
                        </button>
                      )}
                    </div>

                    {item.helper_tooltip && tooltipOpen && (
                      <div className="rounded-xl bg-teal-50/70 border border-teal-200 px-3 py-2 text-xs text-slate-700 leading-relaxed">
                        {item.helper_tooltip}
                      </div>
                    )}

                    {!isEditing ? (
                      <div
                        className={`rounded-xl border px-3.5 py-2.5 space-y-1 ${
                          isClinicianReview
                            ? "bg-amber-50 border-amber-200"
                            : isEdited
                              ? "bg-sky-50/70 border-sky-200"
                              : "bg-slate-50 border-slate-200"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-slate-600 shrink-0">
                            {isClinicianReview
                              ? "Status"
                              : isEdited
                                ? "Your update"
                                : decision.status === "CONFIRMED"
                                  ? "Confirmed"
                                  : "Pre-filled"}
                          </span>
                          <span className="text-sm font-semibold text-slate-900 text-right">
                            {formatDisplayValue(item, decision.value)}
                          </span>
                        </div>
                        {isEdited && (
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 pt-0.5 border-t border-sky-200/70">
                            <span>Original record:</span>
                            <span className="line-through text-right">
                              {formatDisplayValue(item, item.answer_value)}
                            </span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2.5">
                        {item.input_type === "boolean" && (
                          <div className="grid grid-cols-2 gap-2">
                            {[true, false].map((b) => (
                              <button
                                key={String(b)}
                                type="button"
                                onClick={() => {
                                  const same =
                                    JSON.stringify(b) === JSON.stringify(item.answer_value);
                                  setDecisions((prev) => ({
                                    ...prev,
                                    [item.question_key]: {
                                      value: b,
                                      status: same ? "CONFIRMED" : "EDITED",
                                    },
                                  }));
                                  setEditingKey(null);
                                }}
                                className="h-11 rounded-lg border border-slate-300 bg-white text-sm font-medium cursor-pointer hover:border-[var(--teal)]"
                              >
                                {b ? "Yes" : "No"}
                              </button>
                            ))}
                          </div>
                        )}

                        {item.input_type === "select" && (
                          <div className="flex flex-col gap-1.5">
                            {(item.options_json ?? []).map((opt) => (
                              <button
                                key={String(opt.value)}
                                type="button"
                                onClick={() => {
                                  const same =
                                    JSON.stringify(opt.value) ===
                                    JSON.stringify(item.answer_value);
                                  setDecisions((prev) => ({
                                    ...prev,
                                    [item.question_key]: {
                                      value: opt.value,
                                      status: same ? "CONFIRMED" : "EDITED",
                                    },
                                  }));
                                  setEditingKey(null);
                                }}
                                className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-sm cursor-pointer hover:border-[var(--teal)]"
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        )}

                        {item.input_type === "pedigree_array" && (
                          <div className="space-y-2">
                            {renderPedigreeEditor(decision.value, (nextRows) => {
                              setDecisions((prev) => ({
                                ...prev,
                                [item.question_key]: {
                                  value: nextRows,
                                  status: "EDITED",
                                },
                              }));
                            })}
                            <button
                              type="button"
                              onClick={() => setEditingKey(null)}
                              className="w-full h-10 rounded-lg bg-[var(--teal)] text-white text-xs font-semibold cursor-pointer"
                            >
                              Done Editing Relatives
                            </button>
                          </div>
                        )}

                        {item.question_key === "height_cm" && (
                          <div className="space-y-2">
                            <div className="grid grid-cols-2 gap-2">
                              <label className="text-[11px] font-medium text-slate-600 space-y-1">
                                <span>Feet</span>
                                <select
                                  aria-label="Height feet"
                                  value={editFeet}
                                  onChange={(e) => setEditFeet(e.target.value)}
                                  className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3 text-base"
                                >
                                  {[3, 4, 5, 6, 7].map((ft) => (
                                    <option key={ft} value={ft}>
                                      {ft} ft
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <label className="text-[11px] font-medium text-slate-600 space-y-1">
                                <span>Inches</span>
                                <select
                                  aria-label="Height inches"
                                  value={editInches}
                                  onChange={(e) => setEditInches(e.target.value)}
                                  className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3 text-base"
                                >
                                  {Array.from({ length: 12 }, (_, idx) => (
                                    <option key={idx} value={idx}>
                                      {idx} in
                                    </option>
                                  ))}
                                </select>
                              </label>
                            </div>
                            <button
                              type="button"
                              onClick={() => saveEditor(item)}
                              className="w-full h-11 rounded-lg bg-[var(--navy)] text-white text-xs font-semibold cursor-pointer"
                            >
                              Save Height ({editFeet}&apos; {editInches}&quot;)
                            </button>
                          </div>
                        )}

                        {item.question_key === "weight_kg" && (
                          <div className="flex gap-2 items-end">
                            <label className="flex-1 text-[11px] font-medium text-slate-600 space-y-1">
                              <span>Weight (lbs)</span>
                              <div className="relative">
                                <input
                                  type="number"
                                  inputMode="decimal"
                                  min={40}
                                  max={800}
                                  value={editDraft}
                                  onChange={(e) => setEditDraft(e.target.value)}
                                  className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3 pr-10 text-base"
                                />
                                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-500">
                                  lbs
                                </span>
                              </div>
                            </label>
                            <button
                              type="button"
                              onClick={() => saveEditor(item)}
                              className="px-4 h-11 rounded-lg bg-[var(--navy)] text-white text-xs font-semibold cursor-pointer"
                            >
                              Save
                            </button>
                          </div>
                        )}

                        {item.input_type !== "boolean" &&
                          item.input_type !== "select" &&
                          item.input_type !== "pedigree_array" &&
                          item.question_key !== "height_cm" &&
                          item.question_key !== "weight_kg" && (
                            <div className="flex gap-2">
                              <input
                                type={item.input_type === "number" ? "number" : "text"}
                                inputMode={item.input_type === "number" ? "decimal" : "text"}
                                value={editDraft}
                                onChange={(e) => setEditDraft(e.target.value)}
                                className="flex-1 h-11 rounded-lg border border-slate-300 bg-white px-3 text-base"
                              />
                              <button
                                type="button"
                                onClick={() => saveEditor(item)}
                                className="px-4 h-11 rounded-lg bg-[var(--navy)] text-white text-xs font-semibold cursor-pointer"
                              >
                                Save
                              </button>
                            </div>
                          )}
                      </div>
                    )}

                    {item.source_excerpt && (
                      <div className="rounded-lg bg-slate-50/90 border border-slate-200/70 px-3 py-2 text-[11px] text-slate-600 flex items-start gap-1.5">
                        <FileText className="h-3.5 w-3.5 shrink-0 mt-0.5 text-slate-400" />
                        <span>&ldquo;{item.source_excerpt}&rdquo;</span>
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setDecisions((prev) => ({
                            ...prev,
                            [item.question_key]: {
                              value: item.answer_value,
                              status: "CONFIRMED",
                            },
                          }));
                          setEditingKey(null);
                        }}
                        className={`h-11 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                          decision.status === "CONFIRMED"
                            ? "bg-[var(--teal)] text-white"
                            : "border border-[var(--teal)] text-[var(--teal-dark)] bg-white hover:bg-[var(--teal-soft)]"
                        }`}
                      >
                        <Check className="h-4 w-4" />
                        {isEdited || isClinicianReview
                          ? "Use Record"
                          : decision.status === "CONFIRMED"
                            ? "Confirmed"
                            : "Confirm"}
                      </button>

                      <button
                        type="button"
                        onClick={() => openEditor(item, decision.value)}
                        className={`h-11 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                          isEdited
                            ? "border-sky-400 bg-sky-600 text-white hover:bg-sky-700"
                            : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        {isEditing ? "Cancel" : isEdited ? "Edited · Change" : "Edit Answer"}
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setDecisions((prev) => ({
                          ...prev,
                          [item.question_key]: {
                            value: REVIEW_WITH_CLINICIAN_VALUE,
                            status: "REVIEW_CLINICIAN",
                          },
                        }));
                        setEditingKey(null);
                      }}
                      className={`w-full h-9 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                        isClinicianReview
                          ? "border-amber-400 bg-amber-100 text-amber-950 font-semibold"
                          : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-amber-50 hover:border-amber-300"
                      }`}
                    >
                      <Stethoscope className="h-3.5 w-3.5" />
                      {isClinicianReview
                        ? "Flagged: Review with a clinician"
                        : "Unsure — Review with a clinician"}
                    </button>
                  </div>
                );
              })}

              {visibleFreshQuestions.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowAdditionalQuestions((v) => !v)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-xs font-semibold text-[var(--navy)] hover:bg-slate-50 cursor-pointer"
                >
                  {showAdditionalQuestions
                    ? "Hide Additional Screening Questions"
                    : `Answer Additional Health Questions (${visibleFreshQuestions.length} optional)`}
                </button>
              )}
            </div>
          )}

          {/* SECTION B: Fresh Mobile Intake Questions (blank patient or optional extra questions) */}
          {showAdditionalQuestions && (
            <div className="space-y-4">
              {items.length === 0 && (
                <div>
                  <h1 className="text-lg font-semibold tracking-tight">Health Check-In</h1>
                  <p className="text-xs text-[var(--muted)] mt-0.5">
                    Answer what you know below. Tap <span className="font-semibold">?</span> for
                    plain-English explanations, or choose{" "}
                    <strong>Unsure — Review with a clinician</strong> on any question.
                  </p>
                </div>
              )}

              {visibleFreshByDomain.map(([domain, domainQs]) => (
                <div key={domain} className="space-y-3">
                  <div className="flex items-center gap-2 pt-1">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-teal-800 bg-[var(--teal-soft)] px-2.5 py-0.5 rounded-full">
                      {domain}
                    </span>
                    <span className="text-[11px] text-slate-400">{domainQs.length} questions</span>
                  </div>

                  {domainQs.map((q) => {
                    const val = freshAnswers[q.question_key];
                    const isClinicianFlag = isReviewWithClinicianValue(val);
                    const tooltipOpen = Boolean(openTooltips[q.question_key]);

                    return (
                      <div
                        key={q.question_key}
                        data-question-key={q.question_key}
                        className={`rounded-2xl border bg-white p-4 shadow-xs space-y-3 ${
                          isClinicianFlag
                            ? "border-amber-300 bg-amber-50/30"
                            : val !== undefined && val !== ""
                              ? "border-teal-300"
                              : "border-[var(--border)]"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <p className="text-sm font-medium text-slate-900 leading-snug">
                            {q.label_plain_english}
                          </p>
                          {q.helper_tooltip && (
                            <button
                              type="button"
                              aria-label={`Explain ${q.label_plain_english}`}
                              aria-expanded={tooltipOpen}
                              onClick={() => toggleTooltip(q.question_key)}
                              className={`shrink-0 h-7 w-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                                tooltipOpen
                                  ? "bg-[var(--teal)] text-white"
                                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                              }`}
                            >
                              <HelpCircle className="h-4 w-4" />
                            </button>
                          )}
                        </div>

                        {q.helper_tooltip && tooltipOpen && (
                          <div className="rounded-xl bg-teal-50/70 border border-teal-200 px-3 py-2 text-xs text-slate-700 leading-relaxed">
                            {q.helper_tooltip}
                          </div>
                        )}

                        {q.input_type === "boolean" && (
                          <div className="grid grid-cols-2 gap-2">
                            {[
                              { label: "Yes", value: true },
                              { label: "No", value: false },
                            ].map((opt) => (
                              <button
                                key={opt.label}
                                type="button"
                                onClick={() => setFreshAnswer(q.question_key, opt.value)}
                                className={`h-11 rounded-xl border text-sm font-semibold transition-colors cursor-pointer ${
                                  val === opt.value
                                    ? "border-[var(--teal)] bg-[var(--teal)] text-white"
                                    : "border-slate-300 bg-white text-slate-800 hover:border-[var(--teal)]"
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        )}

                        {q.input_type === "select" && (
                          <div className="flex flex-col gap-1.5">
                            {(q.options_json ?? []).map((opt) => (
                              <button
                                key={String(opt.value)}
                                type="button"
                                onClick={() => setFreshAnswer(q.question_key, opt.value)}
                                className={`min-h-[42px] rounded-xl border px-3 py-2 text-left text-xs font-medium cursor-pointer transition-colors ${
                                  val === opt.value
                                    ? "border-[var(--teal)] bg-[var(--teal-soft)] text-[var(--navy)] font-semibold"
                                    : "border-slate-300 bg-white text-slate-700 hover:border-[var(--teal)]"
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        )}

                        {q.input_type === "multiselect" && (
                          <div className="flex flex-wrap gap-2">
                            {(q.options_json?.length
                              ? q.options_json
                              : CANCER_TYPE_OPTIONS
                            ).map((opt) => {
                              const chipVal = String(opt.value);
                              const selected = Array.isArray(val) && val.includes(chipVal);
                              return (
                                <button
                                  key={chipVal}
                                  type="button"
                                  onClick={() =>
                                    toggleMultiselectChip(val, chipVal, (next) =>
                                      setFreshAnswer(q.question_key, next),
                                    )
                                  }
                                  className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                                    selected
                                      ? "border-[var(--teal)] bg-[var(--teal)] text-white"
                                      : "border-slate-300 bg-white text-slate-700 hover:border-[var(--teal)]"
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {q.input_type === "pedigree_array" &&
                          renderPedigreeEditor(val, (nextRows) =>
                            setFreshAnswer(q.question_key, nextRows),
                          )}

                        {q.question_key === "height_cm" && (
                          <div className="grid grid-cols-2 gap-2">
                            <label className="text-[11px] font-medium text-slate-600 space-y-1">
                              <span>Feet</span>
                              <select
                                value={freshHeightFt}
                                onChange={(e) => {
                                  const ft = e.target.value;
                                  setFreshHeightFt(ft);
                                  if (ft) {
                                    const cm =
                                      Math.round(
                                        (Number(ft) * 12 + (Number(freshHeightIn) || 0)) *
                                          2.54 *
                                          10,
                                      ) / 10;
                                    setFreshAnswer("height_cm", cm);
                                  }
                                }}
                                className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm"
                              >
                                <option value="">Select ft</option>
                                {[3, 4, 5, 6, 7].map((ft) => (
                                  <option key={ft} value={ft}>
                                    {ft} ft
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="text-[11px] font-medium text-slate-600 space-y-1">
                              <span>Inches</span>
                              <select
                                value={freshHeightIn}
                                onChange={(e) => {
                                  const inch = e.target.value;
                                  setFreshHeightIn(inch);
                                  if (freshHeightFt) {
                                    const cm =
                                      Math.round(
                                        (Number(freshHeightFt) * 12 + (Number(inch) || 0)) *
                                          2.54 *
                                          10,
                                      ) / 10;
                                    setFreshAnswer("height_cm", cm);
                                  }
                                }}
                                className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm"
                              >
                                {Array.from({ length: 12 }, (_, idx) => (
                                  <option key={idx} value={idx}>
                                    {idx} in
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>
                        )}

                        {q.question_key === "weight_kg" && (
                          <div className="relative">
                            <input
                              type="number"
                              inputMode="decimal"
                              min={40}
                              max={800}
                              placeholder="Enter weight in pounds"
                              value={freshWeightLbs}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setFreshWeightLbs(raw);
                                const lbs = Number(raw);
                                if (raw.trim() !== "" && !Number.isNaN(lbs) && lbs > 0) {
                                  setFreshAnswer(
                                    "weight_kg",
                                    Math.round(lbs * 0.45359237 * 10) / 10,
                                  );
                                }
                              }}
                              className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3 pr-10 text-sm"
                            />
                            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-500">
                              lbs
                            </span>
                          </div>
                        )}

                        {q.input_type === "number" &&
                          q.question_key !== "height_cm" &&
                          q.question_key !== "weight_kg" && (
                            <input
                              type="number"
                              inputMode="decimal"
                              placeholder="Enter a number"
                              value={
                                typeof val === "number" || typeof val === "string"
                                  ? isClinicianFlag
                                    ? ""
                                    : String(val)
                                  : ""
                              }
                              onChange={(e) => {
                                const raw = e.target.value;
                                setFreshAnswer(
                                  q.question_key,
                                  raw.trim() === "" ? "" : Number(raw),
                                );
                              }}
                              className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm"
                            />
                          )}

                        {q.input_type === "text" && (
                          <input
                            type="text"
                            placeholder="Type your answer"
                            value={typeof val === "string" && !isClinicianFlag ? val : ""}
                            onChange={(e) => setFreshAnswer(q.question_key, e.target.value)}
                            className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm"
                          />
                        )}

                        <button
                          type="button"
                          onClick={() =>
                            setFreshAnswer(
                              q.question_key,
                              isClinicianFlag ? "" : REVIEW_WITH_CLINICIAN_VALUE,
                            )
                          }
                          className={`w-full h-9 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                            isClinicianFlag
                              ? "border-amber-400 bg-amber-100 text-amber-950 font-semibold"
                              : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-amber-50 hover:border-amber-300"
                          }`}
                        >
                          <Stethoscope className="h-3.5 w-3.5" />
                          {isClinicianFlag
                            ? "Flagged: Review with a clinician"
                            : "Unsure — Review with a clinician"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          )}

          <button
            id="submit-confirmations-btn"
            type="button"
            disabled={busy || !canSubmit}
            onClick={() => void handleSubmitConfirmations()}
            className="w-full h-12 rounded-xl bg-[var(--teal)] text-white text-sm font-semibold hover:bg-[var(--teal-dark)] disabled:opacity-50 cursor-pointer"
          >
            {busy
              ? "Submitting for Clinician Verification..."
              : items.length > 0 && !allPrepopReviewed
                ? `Review Remaining ${items.length - reviewedCount} Pre-Filled Card(s)`
                : items.length === 0 && freshAnsweredCount === 0
                  ? "Answer at Least 1 Question to Submit"
                  : "Submit for Clinician Verification"}
          </button>
        </div>
      )}

      {/* STAGE 3: Preliminary Confirmation Receipt (NO Clinical Results Shown Directly) */}
      {stage === "DONE" && receipt && (
        <div className="space-y-4 pb-10">
          <div className="rounded-2xl border border-teal-200 bg-white p-5 shadow-xs space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5 text-teal-800">
                <CheckCircle2 className="h-6 w-6 shrink-0" />
                <div>
                  <h1 className="text-base font-semibold text-slate-900">
                    Preliminary Confirmation Receipt
                  </h1>
                  <p className="text-[11px] text-slate-500">
                    Received at {receipt.submitted_at} &middot; {receipt.total_answered} response(s)
                    recorded
                  </p>
                </div>
              </div>
            </div>

            <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200 px-3 py-1 text-xs font-semibold text-amber-900">
              <Clock className="h-3.5 w-3.5 text-amber-700" />
              Submitted for Clinician Verification
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Thank you. Your responses have been securely sent to our clinical team for licensed
              provider verification. A clinician will review your complete health profile before any
              screening recommendations are finalized.
            </p>

            {/* Summary of Submitted Inputs */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-3 text-xs">
              <p className="font-semibold text-[var(--navy)] uppercase tracking-wide text-[11px]">
                Summary of Your Submitted Inputs
              </p>

              {(receipt.height_display || receipt.weight_display || receipt.bmi_display) && (
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-lg bg-white border border-slate-200 p-2 text-center">
                    <p className="text-[10px] text-slate-500">Height</p>
                    <p className="font-semibold text-slate-900">
                      {receipt.height_display ?? "—"}
                    </p>
                  </div>
                  <div className="rounded-lg bg-white border border-slate-200 p-2 text-center">
                    <p className="text-[10px] text-slate-500">Weight</p>
                    <p className="font-semibold text-slate-900">
                      {receipt.weight_display ?? "—"}
                    </p>
                  </div>
                  <div className="rounded-lg bg-white border border-slate-200 p-2 text-center">
                    <p className="text-[10px] text-slate-500">BMI</p>
                    <p className="font-semibold text-slate-900">{receipt.bmi_display ?? "—"}</p>
                  </div>
                </div>
              )}

              <div className="space-y-1">
                <p className="text-[11px] font-semibold text-slate-700">Personal Cancer History</p>
                <p className="text-slate-600">{receipt.personal_cancer_summary}</p>
              </div>

              <div className="space-y-1">
                <p className="text-[11px] font-semibold text-slate-700">Family Cancer History</p>
                {receipt.family_cancer_rows.length > 0 ? (
                  <ul className="space-y-1">
                    {receipt.family_cancer_rows.map((r, idx) => (
                      <li key={idx} className="text-slate-600">
                        &bull; {r.relation}: {r.cancer} ({r.age})
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-slate-600">
                    {receipt.family_cancer_none
                      ? "No family cancer history reported"
                      : "Pending clinician discussion"}
                  </p>
                )}
              </div>

              {receipt.clinician_review_items.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 space-y-1">
                  <p className="text-[11px] font-semibold text-amber-900 flex items-center gap-1">
                    <Stethoscope className="h-3.5 w-3.5" />
                    Items Marked to Review With Your Clinician (
                    {receipt.clinician_review_items.length})
                  </p>
                  <ul className="space-y-0.5 text-[11px] text-amber-950">
                    {receipt.clinician_review_items.map((lbl, idx) => (
                      <li key={idx}>&bull; {lbl}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>

          {/* Next Step: Self-Schedule in App OR Coordinator Callback */}
          <div className="rounded-2xl border border-[var(--border)] bg-white p-5 shadow-xs space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-[var(--navy)]">
                Next Step: Schedule Your Clinician Review
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Pick a visit time right now, or ask a care coordinator to call you to schedule.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                id="mobile-tab-schedule-app"
                type="button"
                onClick={() => setScheduleMode("APP")}
                className={`h-10 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                  scheduleMode === "APP"
                    ? "border-[var(--navy)] bg-[var(--navy)] text-white"
                    : "border-slate-300 bg-white text-slate-700"
                }`}
              >
                <Calendar className="h-3.5 w-3.5" />
                Schedule in App
              </button>
              <button
                id="mobile-tab-coordinator-call"
                type="button"
                onClick={() => setScheduleMode("CALLBACK")}
                className={`h-10 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                  scheduleMode === "CALLBACK"
                    ? "border-[var(--navy)] bg-[var(--navy)] text-white"
                    : "border-slate-300 bg-white text-slate-700"
                }`}
              >
                <PhoneCall className="h-3.5 w-3.5" />
                Have Coordinator Call
              </button>
            </div>

            {scheduleMode === "APP" && (
              <div className="space-y-3">
                {bookedAppt ? (
                  <div
                    id="mobile-appointment-confirmed"
                    className="rounded-xl border border-teal-200 bg-teal-50 p-3.5 space-y-1 text-xs text-teal-950"
                  >
                    <p className="font-semibold flex items-center gap-1.5 text-teal-900">
                      <CheckCircle2 className="h-4 w-4 text-teal-700" />
                      Appointment Requested &amp; Reserved
                    </p>
                    <p>
                      {new Date(bookedAppt.scheduled_start).toLocaleString([], {
                        weekday: "short",
                        month: "short",
                        day: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                    </p>
                    <p className="text-teal-800">
                      {bookedAppt.provider_display} &middot; {bookedAppt.modality}
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="space-y-2 max-h-60 overflow-y-auto">
                      {slots.map((slot) => (
                        <button
                          key={slot.slot_id}
                          type="button"
                          onClick={() => setSelectedSlotId(slot.slot_id)}
                          className={`w-full text-left rounded-xl border p-3 text-xs transition-colors cursor-pointer ${
                            selectedSlotId === slot.slot_id
                              ? "border-[var(--teal)] bg-[var(--teal-soft)]/50"
                              : "border-slate-200 bg-white hover:border-slate-300"
                          }`}
                        >
                          <p className="font-semibold text-slate-900">
                            {new Date(slot.scheduled_start).toLocaleString([], {
                              weekday: "short",
                              month: "short",
                              day: "numeric",
                              hour: "numeric",
                              minute: "2-digit",
                            })}
                          </p>
                          <p className="text-[11px] text-slate-600 mt-0.5">
                            {slot.provider_display} &middot; {slot.modality}
                          </p>
                        </button>
                      ))}
                    </div>
                    <button
                      id="mobile-book-slot-btn"
                      type="button"
                      disabled={scheduleBusy || !selectedSlotId}
                      onClick={() => void handleBookAppointment()}
                      className="w-full h-11 rounded-xl bg-[var(--teal)] text-white text-xs font-semibold hover:bg-[var(--teal-dark)] disabled:opacity-50 cursor-pointer"
                    >
                      {scheduleBusy ? "Booking..." : "Confirm Selected Appointment"}
                    </button>
                  </>
                )}
              </div>
            )}

            {scheduleMode === "CALLBACK" && (
              <div className="space-y-3">
                {callbackConfirmed ? (
                  <div
                    id="mobile-callback-confirmed"
                    className="rounded-xl border border-teal-200 bg-teal-50 p-3.5 space-y-1 text-xs text-teal-950"
                  >
                    <p className="font-semibold flex items-center gap-1.5 text-teal-900">
                      <CheckCircle2 className="h-4 w-4 text-teal-700" />
                      Coordinator Callback Requested
                    </p>
                    <p>
                      Reference: <span className="font-mono font-semibold">{callbackConfirmed.reference_id}</span>
                    </p>
                    <p className="text-teal-800">
                      Preferred window: {callbackConfirmed.preferred_window}
                    </p>
                  </div>
                ) : (
                  <form onSubmit={(e) => void handleRequestCallback(e)} className="space-y-3">
                    <label className="block space-y-1 text-xs font-medium">
                      <span>Best Phone Number to Reach You</span>
                      <input
                        id="mobile-callback-phone"
                        type="tel"
                        required
                        placeholder="(212) 555-0194"
                        value={callbackPhone}
                        onChange={(e) => setCallbackPhone(e.target.value)}
                        className="w-full h-11 rounded-xl border border-slate-300 px-3 text-sm"
                      />
                    </label>
                    <label className="block space-y-1 text-xs font-medium">
                      <span>Preferred Time to Call</span>
                      <select
                        id="mobile-callback-window"
                        value={callbackWindow}
                        onChange={(e) =>
                          setCallbackWindow(
                            e.target.value as "MORNING" | "AFTERNOON" | "EVENING" | "ANYTIME",
                          )
                        }
                        className="w-full h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm"
                      >
                        <option value="ANYTIME">Anytime during business hours</option>
                        <option value="MORNING">Morning (8 AM – 12 PM)</option>
                        <option value="AFTERNOON">Afternoon (12 PM – 5 PM)</option>
                        <option value="EVENING">Evening (5 PM – 7 PM)</option>
                      </select>
                    </label>
                    <label className="block space-y-1 text-xs font-medium">
                      <span>Optional Note for Coordinator</span>
                      <input
                        type="text"
                        maxLength={250}
                        placeholder="e.g., Prefer telehealth or afternoons"
                        value={callbackNote}
                        onChange={(e) => setCallbackNote(e.target.value)}
                        className="w-full h-11 rounded-xl border border-slate-300 px-3 text-sm"
                      />
                    </label>
                    <button
                      id="mobile-request-callback-btn"
                      type="submit"
                      disabled={scheduleBusy}
                      className="w-full h-11 rounded-xl bg-[var(--teal)] text-white text-xs font-semibold hover:bg-[var(--teal-dark)] disabled:opacity-50 cursor-pointer"
                    >
                      {scheduleBusy ? "Sending Request..." : "Request Coordinator Call"}
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

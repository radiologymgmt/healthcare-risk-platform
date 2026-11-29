"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, CheckCircle2, ShieldCheck, Sparkles, UserPlus } from "lucide-react";

interface DemoSeedResult {
  token: string;
  patient_name: string;
  sex_at_birth: string;
  prepopulated: boolean;
  synthetic_dob: string;
  synthetic_zip: string;
}

const DEMO_PRESETS: Array<{
  id: "female_54_prepop" | "male_63_prepop" | "female_42_blank" | "male_56_blank";
  title: string;
  subtitle: string;
  badge: string;
  prepopulated: boolean;
}> = [
  {
    id: "female_54_prepop",
    title: "Claire Bennett · Female, 54",
    subtitle: "Mammogram density, smoking & family breast cancer pre-filled",
    badge: "Pre-Populated",
    prepopulated: true,
  },
  {
    id: "male_63_prepop",
    title: "Marcus Vance · Male, 63",
    subtitle: "PSA, A1c, smoking & hypertension pre-filled from EHR",
    badge: "Pre-Populated",
    prepopulated: true,
  },
  {
    id: "female_42_blank",
    title: "Elena Morales · Female, 42",
    subtitle: "Fresh check-in with no prior pre-populated data",
    badge: "Fresh Intake",
    prepopulated: false,
  },
  {
    id: "male_56_blank",
    title: "David Park · Male, 56",
    subtitle: "Fresh check-in with no prior pre-populated data",
    badge: "Fresh Intake",
    prepopulated: false,
  },
];

export function MobileLandingClient({ isDemoMode }: { isDemoMode: boolean }) {
  const router = useRouter();
  const [tokenInput, setTokenInput] = useState("");
  const [demoInfo, setDemoInfo] = useState<DemoSeedResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Custom Demo Patient Builder
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [customFirst, setCustomFirst] = useState("Jordan");
  const [customLast, setCustomLast] = useState("Rivera");
  const [customDob, setCustomDob] = useState("1978-08-19");
  const [customSex, setCustomSex] = useState<"Female" | "Male" | "Intersex">("Female");
  const [customZip, setCustomZip] = useState("10021");
  const [customPrepop, setCustomPrepop] = useState(true);

  async function generateDemoPatient(payload: Record<string, unknown>) {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/magic-link/demo-seed", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as DemoSeedResult & { error?: string };
      if (!res.ok || !data.token) {
        setError(data.error ?? "Unable to create demo patient session.");
        return;
      }
      setDemoInfo(data);
      setTokenInput(data.token);
    } catch {
      setError("Network error while creating demo patient.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg)]">
      {isDemoMode && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-1.5 text-center text-xs font-medium text-amber-950">
          SYNTHETIC DEMO ENVIRONMENT &mdash; DO NOT ENTER REAL PHI
        </div>
      )}

      <header className="border-b border-[var(--border)] bg-white px-4 h-15 flex items-center justify-center shadow-xs">
        <img
          src="/brand/radmanagement-logo-light.png"
          alt="RadManagement LLC — Clinical Imaging & Radiology Solutions"
          className="h-9 w-auto object-contain"
        />
      </header>

      <main className="flex-1 mx-auto max-w-md w-full px-4 py-6 flex flex-col justify-center gap-5">
        <div className="rounded-2xl border border-[var(--border)] bg-white overflow-hidden shadow-sm">
          <div className="relative h-40 w-full">
            <img
              src="/images/family-hero.jpg"
              alt="Smiling family together outdoors"
              className="h-full w-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[var(--navy)]/95 via-[var(--navy)]/60 to-transparent flex flex-col justify-end p-5 text-white">
              <span className="inline-block w-fit rounded-full bg-[var(--navy)]/80 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#b8f0fa] mb-1">
                2-Minute Care Check-In
              </span>
              <h1 className="text-lg font-bold tracking-tight leading-snug">
                Confirm Your Preventive Health Details
              </h1>
            </div>
          </div>

          <div className="p-5 space-y-5">
            <div className="space-y-2 text-xs text-[var(--muted)] leading-relaxed">
              <p>
                Review any details already on file from your medical records or complete your
                tailored health check-in so your clinician can verify your care plan.
              </p>
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div className="rounded-lg bg-[var(--bg)] border border-[var(--border)] p-2.5 flex items-center gap-1.5 text-[11px] text-[var(--navy)] font-medium">
                  <ShieldCheck className="h-3.5 w-3.5 text-[var(--teal)] shrink-0" />
                  HIPAA-Protected
                </div>
                <div className="rounded-lg bg-[var(--bg)] border border-[var(--border)] p-2.5 flex items-center gap-1.5 text-[11px] text-[var(--navy)] font-medium">
                  <CheckCircle2 className="h-3.5 w-3.5 text-[var(--teal)] shrink-0" />
                  Clinician-Verified
                </div>
              </div>
            </div>

            {isDemoMode && (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)]/70 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-bold text-[var(--navy)] flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5 text-[var(--teal)]" />
                    Create Synthetic Demo Patient
                  </p>
                  <button
                    id="toggle-custom-demo-patient-btn"
                    type="button"
                    onClick={() => setShowCustomForm((v) => !v)}
                    className="text-[11px] font-semibold text-[var(--teal-dark)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <UserPlus className="h-3 w-3" />
                    {showCustomForm ? "Use Presets" : "Custom Patient"}
                  </button>
                </div>

                {!showCustomForm ? (
                  <div className="grid grid-cols-1 gap-2">
                    {DEMO_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        id={`demo-preset-${p.id}`}
                        type="button"
                        disabled={loading}
                        onClick={() => void generateDemoPatient({ preset: p.id })}
                        className="text-left rounded-xl border border-slate-200 bg-white hover:border-[var(--teal)] hover:bg-[var(--teal-soft)]/30 p-3 transition-all cursor-pointer disabled:opacity-50"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[var(--navy)]">{p.title}</span>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                              p.prepopulated
                                ? "bg-[var(--teal-soft)] text-[var(--teal-dark)]"
                                : "bg-slate-100 text-slate-700"
                            }`}
                          >
                            {p.badge}
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--muted)] mt-0.5">{p.subtitle}</p>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-2.5 bg-white rounded-xl border border-slate-200 p-3">
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block space-y-1 text-[11px] font-semibold text-[var(--navy)]">
                        <span>First Name</span>
                        <input
                          id="custom-demo-first"
                          value={customFirst}
                          onChange={(e) => setCustomFirst(e.target.value)}
                          className="w-full h-9 rounded-lg border border-slate-300 px-2.5 text-xs font-normal"
                        />
                      </label>
                      <label className="block space-y-1 text-[11px] font-semibold text-[var(--navy)]">
                        <span>Last Name</span>
                        <input
                          id="custom-demo-last"
                          value={customLast}
                          onChange={(e) => setCustomLast(e.target.value)}
                          className="w-full h-9 rounded-lg border border-slate-300 px-2.5 text-xs font-normal"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <label className="block space-y-1 text-[11px] font-semibold text-[var(--navy)]">
                        <span>DOB</span>
                        <input
                          id="custom-demo-dob"
                          type="date"
                          value={customDob}
                          onChange={(e) => setCustomDob(e.target.value)}
                          className="w-full h-9 rounded-lg border border-slate-300 px-2 text-xs font-normal"
                        />
                      </label>
                      <label className="block space-y-1 text-[11px] font-semibold text-[var(--navy)]">
                        <span>Sex at Birth</span>
                        <select
                          id="custom-demo-sex"
                          value={customSex}
                          onChange={(e) =>
                            setCustomSex(e.target.value as "Female" | "Male" | "Intersex")
                          }
                          className="w-full h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs font-normal"
                        >
                          <option value="Female">Female</option>
                          <option value="Male">Male</option>
                          <option value="Intersex">Intersex</option>
                        </select>
                      </label>
                      <label className="block space-y-1 text-[11px] font-semibold text-[var(--navy)]">
                        <span>ZIP</span>
                        <input
                          id="custom-demo-zip"
                          value={customZip}
                          maxLength={10}
                          onChange={(e) => setCustomZip(e.target.value)}
                          className="w-full h-9 rounded-lg border border-slate-300 px-2 text-xs font-mono font-normal"
                        />
                      </label>
                    </div>

                    <label className="flex items-center gap-2 text-xs text-[var(--navy)] pt-0.5 cursor-pointer">
                      <input
                        id="custom-demo-prepop"
                        type="checkbox"
                        checked={customPrepop}
                        onChange={(e) => setCustomPrepop(e.target.checked)}
                        className="h-4 w-4 accent-[var(--teal)]"
                      />
                      <span>Pre-populate with sample EHR / lab records</span>
                    </label>

                    <button
                      id="create-custom-demo-patient-btn"
                      type="button"
                      disabled={loading || !customFirst.trim() || !customLast.trim() || !customDob}
                      onClick={() =>
                        void generateDemoPatient({
                          preset: "custom",
                          first_name: customFirst.trim(),
                          last_name: customLast.trim(),
                          dob: customDob,
                          sex_at_birth: customSex,
                          zip_code: customZip.trim() || "10021",
                          prepopulate_data: customPrepop,
                        })
                      }
                      className="w-full h-10 rounded-xl bg-[var(--teal)] hover:bg-[var(--teal-dark)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {loading ? "Creating Patient..." : "Create Custom Demo Patient Link"}
                    </button>
                  </div>
                )}

                {error && (
                  <p className="text-xs text-rose-700 font-medium">{error}</p>
                )}

                {demoInfo && (
                  <div className="rounded-xl bg-[var(--teal-soft)] border border-[var(--teal)]/40 p-3 text-[11px] text-[var(--navy)] space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-bold">
                        Ready: {demoInfo.patient_name} ({demoInfo.sex_at_birth})
                      </p>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white text-[var(--teal-dark)]">
                        {demoInfo.prepopulated ? "Pre-Populated" : "Fresh Blank Intake"}
                      </span>
                    </div>
                    <p className="font-mono">
                      DOB: {demoInfo.synthetic_dob} &middot; ZIP: {demoInfo.synthetic_zip}
                    </p>
                  </div>
                )}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (tokenInput.trim()) router.push(`/m/${encodeURIComponent(tokenInput.trim())}`);
              }}
              className="space-y-3"
            >
              <label className="block space-y-1 text-xs font-semibold text-[var(--navy)]">
                <span>Your Invitation Code</span>
                <input
                  aria-label="Magic link token"
                  placeholder="Paste invitation token or pick a demo patient above..."
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  className="w-full h-11 rounded-xl border border-slate-300 px-3 text-xs font-mono font-normal"
                />
              </label>
              <button
                id="open-mobile-review-btn"
                type="submit"
                disabled={!tokenInput.trim()}
                className="w-full h-11 rounded-xl bg-[var(--navy)] hover:bg-[var(--navy-dark)] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer transition-colors"
              >
                Open My Secure Check-In
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>
          </div>
        </div>
      </main>
    </div>
  );
}

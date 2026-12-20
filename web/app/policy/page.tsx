"use client";

import { useEffect, useState, type FormEvent } from "react";
import { AppShell } from "@/components/AppShell";
import { Badge, Button, Card, CardHeader, errorText, PageHeader, toast } from "@/components/ui";
import { api } from "@/lib/api";

interface Section { id: string; title: string; text: string }
interface Answer {
  status: "answered" | "not_found";
  answer: string;
  citations: { sectionId: string; title: string }[];
  mode: string;
}

const EXAMPLES = ["How late can I call out sick?", "Can I swap shifts during probation?", "Do I get a meal break on a 6 hour shift?", "What's the dress code?", "Can I bring my dog to work?"];

export default function PolicyPage() {
  return (
    <AppShell>
      <PolicyQA />
    </AppShell>
  );
}

function PolicyQA() {
  const [question, setQuestion] = useState("");
  const [history, setHistory] = useState<(Answer & { question: string })[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<Section[]>("/policy/sections").then(setSections);
  }, []);

  async function ask(e?: FormEvent, text?: string) {
    e?.preventDefault();
    const draft = (text ?? question).trim();
    if (draft.length < 3) return;
    setBusy(true);
    try {
      const answer = await api.post<Answer>("/policy/ask", { question: draft });
      setHistory((previous) => [{ ...answer, question: draft }, ...previous]);
      setQuestion("");
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  function jump(id: string) {
    setOpenId(id);
    document.getElementById(`section-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  return (
    <>
      <PageHeader title="Handbook Q&A" subtitle="Answers come only from the team handbook, with the section they came from. If the handbook doesn't say, you'll be told so." />
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div>
          <Card className="mb-6 p-5">
            <form onSubmit={ask} className="flex flex-col gap-3 sm:flex-row">
              <input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ask about sick days, breaks, swaps, dress code…" className="flex-1" maxLength={300} />
              <Button type="submit" busy={busy} disabled={question.trim().length < 3}>Ask</Button>
            </form>
            <div className="mt-3 flex flex-wrap gap-2">
              {EXAMPLES.map((ex) => (
                <button key={ex} onClick={() => ask(undefined, ex)} className="rounded-full border border-ink-300 px-3 py-1 text-xs text-ink-700 hover:border-brand-500 hover:text-brand-700">{ex}</button>
              ))}
            </div>
          </Card>
          <div className="space-y-4">
            {history.map((h, i) => (
              <Card key={i} className="px-5 py-4">
                <p className="text-sm font-medium text-ink-900">{h.question}</p>
                <div className={`mt-3 rounded-lg px-4 py-3 ${h.status === "answered" ? "bg-brand-50" : "bg-ink-100"}`}>
                  <p className="text-sm text-ink-900">{h.answer}</p>
                  {h.citations.length > 0 && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="text-xs text-ink-500">Source:</span>
                      {h.citations.map((c) => (
                        <button key={c.sectionId} onClick={() => jump(c.sectionId)}><Badge color="blue">§ {c.title}</Badge></button>
                      ))}
                    </div>
                  )}
                </div>
              </Card>
            ))}
          </div>
        </div>

        <Card className="h-fit">
          <CardHeader title="Handbook" subtitle={`${sections.length} sections · sample handbook for the demo`} />
          <ul className="max-h-[70vh] divide-y divide-ink-100 overflow-y-auto">
            {sections.map((s) => (
              <li key={s.id} id={`section-${s.id}`} className={openId === s.id ? "bg-brand-50" : ""}>
                <button onClick={() => setOpenId(openId === s.id ? null : s.id)} className="w-full px-5 py-2.5 text-left text-sm font-medium text-ink-900 hover:bg-ink-50">
                  {openId === s.id ? "▾" : "▸"} {s.title}
                </button>
                {openId === s.id && <p className="px-5 pb-3 text-sm text-ink-700">{s.text}</p>}
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}

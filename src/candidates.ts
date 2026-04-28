import { readFileSync, writeFileSync } from "fs";

interface Consumer {
  tool: string;
  toolkit: string;
  param: string;
  normalized_key: string;
  required: boolean;
  description: string;
}

interface Producer {
  tool: string;
  toolkit: string;
  field: string;
  normalized_key: string;
  source: string;
  description: string;
}

interface Signatures {
  consumers: Consumer[];
  producers: Producer[];
}

interface CandidateEdge {
  source: string;
  target: string;
  via_field: string;
  normalized_key: string;
  score: number;
  producer_field: string;
  consumer_param: string;
  producer_toolkit: string;
  consumer_toolkit: string;
  producer_source: string;
}

const signatures = JSON.parse(readFileSync("signatures.json", "utf-8")) as Signatures;
const genericFields = new Set(["id", "name", "title", "body", "content", "query"]);
const readOps = /(^|_)(list|search|get|find|read|fetch|lookup|retrieve)(_|$)/;
const writeOps = /(^|_)(create|update|delete|reply|send|add|modify|comment|assign|share|remove|post|patch|merge)(_|$)/;

function isGeneric(raw: string, normalized: string) {
  return genericFields.has(raw.toLowerCase()) || genericFields.has(normalized);
}

function scoreCandidate(producer: Producer, consumer: Consumer): number {
  let score = 0;
  if (producer.normalized_key === consumer.normalized_key) score += 0.4;
  if (producer.toolkit === consumer.toolkit) score += 0.2;
  if (readOps.test(producer.tool.toLowerCase())) score += 0.2;
  if (writeOps.test(consumer.tool.toLowerCase())) score += 0.2;
  if (producer.source === "schema") score += 0.05;
  if (consumer.required) score += 0.05;
  if (isGeneric(producer.field, producer.normalized_key) || isGeneric(consumer.param, consumer.normalized_key)) {
    score -= 0.3;
  }
  return Number(score.toFixed(2));
}

const candidates: CandidateEdge[] = [];
const seen = new Set<string>();

for (const producer of signatures.producers) {
  for (const consumer of signatures.consumers) {
    if (producer.tool === consumer.tool) continue;
    if (producer.normalized_key !== consumer.normalized_key) continue;
    const score = scoreCandidate(producer, consumer);
    if (score < 0.55) continue;
    const key = `${producer.tool}->${consumer.tool}:${consumer.param}:${producer.normalized_key}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({
      source: producer.tool,
      target: consumer.tool,
      via_field: consumer.param,
      normalized_key: consumer.normalized_key,
      score,
      producer_field: producer.field,
      consumer_param: consumer.param,
      producer_toolkit: producer.toolkit,
      consumer_toolkit: consumer.toolkit,
      producer_source: producer.source,
    });
  }
}

candidates.sort((a, b) => b.score - a.score || a.source.localeCompare(b.source));
const perKeyLimit = 120;
const perKeyCount = new Map<string, number>();
const diversified = candidates.filter((candidate) => {
  const count = perKeyCount.get(candidate.normalized_key) ?? 0;
  if (count >= perKeyLimit) return false;
  perKeyCount.set(candidate.normalized_key, count + 1);
  return true;
});
const capped = diversified.slice(0, 500);

writeFileSync("candidate_edges.json", JSON.stringify(capped, null, 2), "utf-8");
console.log(`candidate edges: ${capped.length}`);

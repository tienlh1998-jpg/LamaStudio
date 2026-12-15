import { z } from 'zod';
import { effectSchemas } from './effect-registry.mjs';

export const assetId = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
const source = { sourceId: assetId };
const version = { ...source, versionId: assetId };
const revision = z.number().int().positive();
const region = z.strictObject({ start: z.number().min(0), end: z.number().positive() });
const steps = z.array(z.discriminatedUnion('type', effectSchemas().map(effect => {
  const fields = Object.fromEntries(Object.entries(effect.parameters).map(([key, spec]) => {
    const value = spec.enum ? z.union(spec.enum.map(item => z.literal(item)))
      : spec.type === 'uuid' ? assetId : z.number().min(spec.min).max(spec.max);
    return [key, spec.required ? value : value.optional()];
  }));
  return z.strictObject({ type: z.literal(effect.type), enabled: z.boolean().optional(),
    schemaVersion: z.literal(1).optional(), region: region.optional(), ...fields });
}))).min(1).max(10);
const target = { ...source, revision, targetType: z.enum(['take', 'version']), targetId: assetId, requestId: assetId.optional() };
const processing = { ...source, revision, takeId: assetId, steps, requestId: assetId.optional() };

export const tools = {
  get_capabilities: ['Discover available audio operations.', {}],
  get_app_status: ['Read processing availability.', {}],
  list_albums: ['List allowed albums.', {}],
  get_album: ['Read a locked album and track settings.', { albumId: assetId }],
  render_album: ['Render a locked album revision and return chapters and QC as a job.', {
    albumId: assetId, revision, format: z.enum(['wav24', 'flac']), edition: z.enum(['clean', 'radio']),
    radio: z.strictObject({ targetLufs: z.union([z.literal(-23), z.literal(-16), z.literal(-14)]).optional(),
      truePeak: z.union([z.literal(-2), z.literal(-1.5), z.literal(-1)]).optional(), steps: steps.optional() }).optional(),
    video: z.boolean().optional(), videoPreview: region.optional(), requestId: assetId.optional()
  }],
  list_projects: ['List allowed projects.', {}],
  get_project: ['Read an allowed project.', { projectId: assetId }],
  list_sources: ['List allowed audio sources.', {}],
  get_source: ['Get source identity and revision.', source],
  list_takes: ['List takes for a source.', source],
  list_versions: ['List versions for a source.', source],
  analyze_audio: ['Start full-file audio analysis, optionally including persistent tonal evidence.', { ...target, tonal: z.boolean().optional() }],
  analyze_audio_region: ['Analyze an audio region from 0.2 to 60 seconds.', { ...target, region }],
  measure_loudness: ['Measure LUFS and true peak in an analysis job.', target],
  get_audio_report: ['Read a stored source analysis report.', { ...source, reportId: assetId }],
  generate_qc_report: ['Start a technical QC report for a take or version.', target],
  list_effects: ['List registered effects.', {}],
  get_effect_schema: ['Get one effect parameter schema.', { type: z.string().max(40) }],
  analyze_filter_safety: ['Model precision EQ response, phase, impulse and pole stability at the supplied sample rate.', {
    steps, sampleRate: z.number().int().min(8000).max(192000)
  }],
  validate_effect_chain: ['Validate a bounded effect chain.', { steps }],
  create_processing_plan: ['Create an advisory plan from a stored take report.', {
    ...source, revision, takeId: assetId, reportId: assetId, intent: z.string().trim().min(1).max(500)
  }],
  render_preview: ['Render a region for A/B listening.', { ...processing, region }],
  render_version: ['Render a new immutable version.', processing],
  generate_difference_signal: ['Create a Float32 source-minus-version monitor with alignment and statistics.', {
    ...version, revision, requestId: assetId.optional()
  }],
  compare_versions: ['Get stored independent measurements for two versions of one take.', { ...version, otherVersionId: assetId }],
  get_job_status: ['Check an MCP job state.', { jobId: assetId }],
  get_job_result: ['Read an MCP job and its result.', { jobId: assetId }],
  cancel_job: ['Cancel an MCP processing job.', { jobId: assetId }],
  request_version_approval: ['Request human approval via the source workspace.', version],
  get_approval_status: ['Check whether the user approved a version.', version],
  adopt_approved_version: ['Make an approved version available for project import.', { ...version, revision, requestId: assetId }]
};

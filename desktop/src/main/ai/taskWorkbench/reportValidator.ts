/**
 * T06 — Independent Markdown report validator (A05 golden sample).
 *
 * Pure module: only depends on `node:crypto` and the standard library so it can run in the
 * main process, in unit tests and offline. It never trusts a model's self-reported "DONE";
 * the verdict is derived exclusively from source checklist items and report content.
 */
import { createHash } from 'node:crypto'

export interface MarkdownSourceInput {
  readonly name: string
  readonly content: string
  /** Optional caller-supplied digest (informational only; validation recomputes sha256). */
  readonly sha256?: string
}

export type ValidationIssueCode =
  | 'unsupported_format'
  | 'input_changed'
  | 'missing_line'
  | 'duplicate_line'
  | 'wrong_source'
  | 'completed_item_included'
  | 'invalid_line_format'
  | 'multiple_checkboxes'
  | 'order_mismatch'
  | 'empty_report'
  | 'unexpected_line'
  | 'unexpected_content'
  | 'extra_file'
  | 'missing_output'

export interface ValidationIssue {
  readonly code: ValidationIssueCode
  /** Human-readable zh-CN message with the actionable diff (line numbers, expected, actual). */
  readonly message: string
  /** 1-based line number in the report, when the issue points at a report line. */
  readonly line?: number
  /** 1-based line number in the expected report, for missing / misplaced lines. */
  readonly expectedLine?: number
  readonly expected?: string
  readonly actual?: string
  readonly sourceName?: string
}

export interface ValidationResult {
  readonly ok: boolean
  readonly expectedLines: readonly string[]
  readonly actualLines: readonly string[]
  readonly issues: readonly ValidationIssue[]
  readonly noPendingItems: boolean
}

export interface ValidateReportOptions {
  /** Output file name; must end with `.md` (case-insensitive). Defaults to `report.md`. */
  readonly outputName?: string
  /** Expected sha256 per source name; mismatches or missing sources report `input_changed`. */
  readonly expectedInputHashes?: Readonly<Record<string, string>>
}

export interface ValidateOutputFileSetOptions {
  /** Compare file names case-insensitively (Windows default). Defaults to true. */
  readonly caseInsensitive?: boolean
}

export interface OutputFileSetValidationResult {
  readonly ok: boolean
  readonly expectedOutputName: string | null
  readonly actualNames: readonly string[]
  readonly issues: readonly ValidationIssue[]
}

export interface MarkdownChecklistItem {
  readonly text: string
  readonly checked: boolean
  /** 1-based line number in the source file. */
  readonly line: number
}

export interface ParsedMarkdownSource {
  /** Original input name. */
  readonly rawName: string
  /** Basename used in expected report lines (supports Chinese and paths). */
  readonly sourceName: string
  readonly pending: readonly MarkdownChecklistItem[]
  readonly completed: readonly MarkdownChecklistItem[]
}

interface ExpectedEntry {
  readonly index: number
  readonly sourceRawName: string
  readonly sourceName: string
  readonly text: string
  readonly line: string
  readonly sourceLine: number
}

const CHECKBOX_ITEM_RE = /^\s*[-*+]\s+\[( |x|X)\]\s+(.+?)\s*$/
const REPORT_LINE_RE = /^([^:]+):\s?(.*)$/
const CHECKBOX_TOKEN_RE = /\[[ xX]\]/g

export const SUPPORTED_REPORT_EXTENSION = '.md'

/** Recomputes the lowercase hex sha256 of UTF-8 content. */
export function sha256Hex(content: string): string {
  return createHash('sha256')
    .update(content ?? '', 'utf8')
    .digest('hex')
}

/** Normalizes CRLF / lone CR to LF. */
export function normalizeNewlines(content: string): string {
  return (content ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

/**
 * Source display name: the input name with any directory prefix stripped (basename).
 * Handles both `/` and `\` separators and Chinese names.
 */
export function normalizeSourceName(name: string): string {
  const trimmed = (name ?? '').trim()
  if (!trimmed) return ''
  const segments = trimmed
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment.length > 0)
  return segments.length > 0 ? segments[segments.length - 1] : trimmed
}

/** Parses every checklist item (`- [ ]`, `* [x]`, `+ [X]`) in original line order. */
export function parseMarkdownChecklistItems(content: string): MarkdownChecklistItem[] {
  const lines = normalizeNewlines(content).split('\n')
  const items: MarkdownChecklistItem[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const match = CHECKBOX_ITEM_RE.exec(lines[index])
    if (!match) continue
    const marker = match[1]
    const text = match[2].trim()
    if (!text) continue
    items.push({ text, checked: marker === 'x' || marker === 'X', line: index + 1 })
  }
  return items
}

/** Returns the unchecked (`[ ]`) checklist item texts of one source, in line order. */
export function parsePendingMarkdownItems(content: string): string[] {
  return parseMarkdownChecklistItems(content)
    .filter((item) => !item.checked)
    .map((item) => item.text)
}

function parseSources(sources: readonly MarkdownSourceInput[]): ParsedMarkdownSource[] {
  return sources.map((source) => {
    const items = parseMarkdownChecklistItems(source.content)
    return {
      rawName: source.name,
      sourceName: normalizeSourceName(source.name) || source.name,
      pending: items.filter((item) => !item.checked),
      completed: items.filter((item) => item.checked)
    }
  })
}

function buildExpectedEntries(parsedSources: readonly ParsedMarkdownSource[]): ExpectedEntry[] {
  const entries: ExpectedEntry[] = []
  // Source input order, then original line order inside each source.
  for (const source of parsedSources) {
    for (const item of source.pending) {
      entries.push({
        index: entries.length,
        sourceRawName: source.rawName,
        sourceName: source.sourceName,
        text: item.text,
        line: `${source.sourceName}: ${item.text}`,
        sourceLine: item.line
      })
    }
  }
  return entries
}

/** Expected report lines in source order → line order: `${sourceName}: ${text}`. */
export function expectedReportLines(sources: readonly MarkdownSourceInput[]): string[] {
  return buildExpectedEntries(parseSources(sources)).map((entry) => entry.line)
}

function normalizeReportLines(reportContent: string | null | undefined): string[] {
  const normalized = normalizeNewlines(reportContent ?? '')
  // Ignore whole-text leading/trailing whitespace (blank lines and trailing spaces).
  const trimmed = normalized.replace(/^\s+|\s+$/g, '')
  if (trimmed === '') return []
  return trimmed.split('\n').map((line) => line.trim())
}

function checkOutputName(outputName: string | undefined): ValidationIssue | null {
  if (outputName == null) return null
  const trimmed = outputName.trim()
  if (trimmed.toLowerCase().endsWith(SUPPORTED_REPORT_EXTENSION)) return null
  return {
    code: 'unsupported_format',
    message: `不支持的输出格式：${outputName}（仅支持 UTF-8 Markdown 报告，扩展名 .md）`,
    actual: trimmed,
    expected: `*.${SUPPORTED_REPORT_EXTENSION}`
  }
}

function checkInputHashes(
  sources: readonly MarkdownSourceInput[],
  expectedInputHashes: Readonly<Record<string, string>>
): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const entries = Object.entries(expectedInputHashes)
  const matchedKeys = new Set<string>()

  for (const source of sources) {
    const basename = normalizeSourceName(source.name)
    for (const [key, expectedHash] of entries) {
      if (key !== source.name && normalizeSourceName(key) !== basename) continue
      matchedKeys.add(key)
      const actualHash = sha256Hex(source.content)
      if (
        actualHash.toLowerCase() !==
        String(expectedHash ?? '')
          .trim()
          .toLowerCase()
      ) {
        issues.push({
          code: 'input_changed',
          sourceName: source.name,
          message: `来源 ${source.name} 内容已变化：期望哈希 ${String(expectedHash).trim()}，实际哈希 ${actualHash}`,
          expected: String(expectedHash).trim(),
          actual: actualHash
        })
      }
    }
  }

  for (const [key] of entries) {
    if (matchedKeys.has(key)) continue
    issues.push({
      code: 'input_changed',
      sourceName: key,
      message: `来源缺失或已改名：预期输入 ${key} 不在本次来源列表中`
    })
  }

  return issues
}

/**
 * Validates a model-produced Markdown report against the checklist items of its sources.
 *
 * Stateless and deterministic: the same inputs always produce the same result. Auto-correction
 * (at most one retry) is the caller's responsibility (T07).
 */
export function validateMarkdownReport(
  sources: readonly MarkdownSourceInput[],
  reportContent: string | null | undefined,
  options: ValidateReportOptions = {}
): ValidationResult {
  const parsedSources = parseSources(sources)
  const expectedEntries = buildExpectedEntries(parsedSources)
  const expectedLines = expectedEntries.map((entry) => entry.line)
  const noPendingItems = expectedEntries.length === 0
  const actualLines = normalizeReportLines(reportContent)

  const formatIssue = checkOutputName(options.outputName)
  if (formatIssue) {
    return { ok: false, expectedLines, actualLines, issues: [formatIssue], noPendingItems }
  }

  const issues: ValidationIssue[] = []
  if (options.expectedInputHashes) {
    issues.push(...checkInputHashes(sources, options.expectedInputHashes))
  }

  // All sources are fully checked: the only valid artifact is "no report".
  if (noPendingItems) {
    if (actualLines.length > 0) {
      issues.push({
        code: 'unexpected_content',
        line: 1,
        actual: actualLines[0],
        message: `没有未完成事项，不应生成报告，但实际提供了 ${actualLines.length} 行内容（第 1 行：${actualLines[0]}）`
      })
    }
    return { ok: issues.length === 0, expectedLines, actualLines, issues, noPendingItems }
  }

  if (actualLines.length === 0) {
    issues.push({
      code: 'empty_report',
      message: `报告为空或不存在：缺少 ${expectedEntries.length} 条预期行（${expectedLines.join('；')}）`,
      expected: expectedLines.join('\n')
    })
    return { ok: false, expectedLines, actualLines, issues, noPendingItems }
  }

  const pendingTexts = new Set(expectedEntries.map((entry) => entry.text))
  const completedTexts = new Map<string, string>()
  for (const source of parsedSources) {
    for (const item of source.completed) {
      if (!completedTexts.has(item.text)) completedTexts.set(item.text, source.sourceName)
    }
  }

  const consumed = new Array<boolean>(expectedEntries.length).fill(false)
  let lastMatchedIndex = -1

  for (let lineIndex = 0; lineIndex < actualLines.length; lineIndex += 1) {
    const line = lineIndex + 1
    const actual = actualLines[lineIndex]

    if (actual === '') {
      issues.push({
        code: 'unexpected_line',
        line,
        actual,
        message: `第 ${line} 行为多余的空行，预期之外的内容`
      })
      continue
    }

    const match = REPORT_LINE_RE.exec(actual)
    const parsedSourceRaw = match ? match[1].trim() : ''
    const text = match ? match[2].trim() : ''
    if (!match || !parsedSourceRaw || !text) {
      issues.push({
        code: 'invalid_line_format',
        line,
        actual,
        message: `第 ${line} 行格式非法（应为 "来源: 文本"，缺少来源前缀或文本）：${actual}`
      })
      continue
    }

    const checkboxTokens = text.match(CHECKBOX_TOKEN_RE) ?? []
    if (checkboxTokens.length >= 2) {
      issues.push({
        code: 'multiple_checkboxes',
        line,
        actual,
        message: `第 ${line} 行包含多个复选框标记（报告只能写纯文本行）：${actual}`
      })
      continue
    }
    if (checkboxTokens.length === 1) {
      const token = checkboxTokens[0]
      if (token === '[ ]') {
        issues.push({
          code: 'multiple_checkboxes',
          line,
          actual,
          message: `第 ${line} 行仍然带有待办复选框标记 [ ]（应只写去除复选框后的文本）：${actual}`
        })
      } else {
        issues.push({
          code: 'completed_item_included',
          line,
          actual,
          message: `第 ${line} 行包含已完成标记 ${token}，已完成事项不应写入报告：${actual}`
        })
      }
      continue
    }

    if (completedTexts.has(text) && !pendingTexts.has(text)) {
      const completedSource = completedTexts.get(text)
      issues.push({
        code: 'completed_item_included',
        line,
        actual,
        sourceName: completedSource,
        message: `第 ${line} 行是已完成事项（来源 ${completedSource}），不应出现在报告中：${actual}`
      })
      continue
    }

    const parsedSource = normalizeSourceName(parsedSourceRaw)
    const candidates = expectedEntries.filter((entry) => entry.sourceName === parsedSource && entry.text === text)
    const entry = candidates.find((candidate) => !consumed[candidate.index])

    if (entry) {
      if (entry.index < lastMatchedIndex) {
        issues.push({
          code: 'order_mismatch',
          line,
          expectedLine: entry.index + 1,
          expected: entry.line,
          actual,
          message: `第 ${line} 行顺序错误：实际为 "${actual}"，按来源与行序应位于 "${expectedEntries[lastMatchedIndex].line}" 之后（预期第 ${entry.index + 1} 行）`
        })
      }
      consumed[entry.index] = true
      if (entry.index > lastMatchedIndex) lastMatchedIndex = entry.index
      continue
    }

    if (candidates.length > 0) {
      issues.push({
        code: 'duplicate_line',
        line,
        expectedLine: candidates[0].index + 1,
        expected: candidates[0].line,
        actual,
        message: `第 ${line} 行为重复行：${actual}（预期只出现一次，对应预期第 ${candidates[0].index + 1} 行）`
      })
      continue
    }

    const expectedForText = expectedEntries.find((candidate) => candidate.text === text)
    if (expectedForText) {
      issues.push({
        code: 'wrong_source',
        line,
        expectedLine: expectedForText.index + 1,
        expected: expectedForText.line,
        actual,
        sourceName: parsedSource,
        message: `第 ${line} 行来源错误：文本 "${text}" 来自 ${expectedForText.sourceName}，期望 "${expectedForText.line}"，实际 "${actual}"`
      })
      continue
    }

    issues.push({
      code: 'unexpected_line',
      line,
      actual,
      message: `第 ${line} 行为预期之外的额外内容：${actual}`
    })
  }

  for (const entry of expectedEntries) {
    if (consumed[entry.index]) continue
    issues.push({
      code: 'missing_line',
      expectedLine: entry.index + 1,
      expected: entry.line,
      message: `缺少第 ${entry.index + 1} 条预期行："${entry.line}"（来源 ${entry.sourceRawName} 第 ${entry.sourceLine} 行）`
    })
  }

  return { ok: issues.length === 0, expectedLines, actualLines, issues, noPendingItems }
}

function fileKey(name: string, caseInsensitive: boolean): string {
  const basename = normalizeSourceName(name).normalize('NFC')
  return caseInsensitive ? basename.toLowerCase() : basename
}

/**
 * Checks the output file set of a task: exactly the expected report file, nothing extra.
 * Pass `expectedOutputName = null` when no report should be written (no pending items).
 */
export function validateOutputFileSet(
  expectedOutputName: string | null | undefined,
  actualNames: readonly string[],
  options: ValidateOutputFileSetOptions = {}
): OutputFileSetValidationResult {
  const caseInsensitive = options.caseInsensitive ?? true
  const expected = expectedOutputName?.trim() ? expectedOutputName.trim() : null
  const issues: ValidationIssue[] = []
  const actualList = [...actualNames]

  if (expected) {
    const expectedKey = fileKey(expected, caseInsensitive)
    let found = false
    for (const actualName of actualList) {
      if (fileKey(actualName, caseInsensitive) === expectedKey) {
        found = true
        continue
      }
      issues.push({
        code: 'extra_file',
        actual: actualName,
        message: `发现额外产物文件：${actualName}（预期只生成 ${expected}）`
      })
    }
    if (!found) {
      issues.push({
        code: 'missing_output',
        expected,
        message: `缺少预期产物文件：${expected}`
      })
    }
  } else {
    for (const actualName of actualList) {
      issues.push({
        code: 'extra_file',
        actual: actualName,
        message: `不应生成任何产物，但发现额外文件：${actualName}`
      })
    }
  }

  return {
    ok: issues.length === 0,
    expectedOutputName: expected,
    actualNames: actualList,
    issues
  }
}

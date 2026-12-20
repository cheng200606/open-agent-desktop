import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import {
  expectedReportLines,
  normalizeSourceName,
  parseMarkdownChecklistItems,
  parsePendingMarkdownItems,
  sha256Hex,
  validateMarkdownReport,
  validateOutputFileSet,
  type MarkdownSourceInput,
  type ValidationIssue,
  type ValidationResult
} from '../reportValidator'

function fixture(relativePath: string): string {
  return readFileSync(new URL(`../fixtures/reportValidator/${relativePath}`, import.meta.url), 'utf8')
}

const SOURCE_A = fixture('a.md')
const SOURCE_B = fixture('b.md')
const REPORT = fixture('report.md')

function goldenSources(): MarkdownSourceInput[] {
  return [
    { name: 'a.md', content: SOURCE_A },
    { name: 'b.md', content: SOURCE_B }
  ]
}

function codes(result: ValidationResult): string[] {
  return result.issues.map((issue) => issue.code)
}

function only(result: ValidationResult, code: ValidationIssue['code']): ValidationIssue {
  const matching = result.issues.filter((issue) => issue.code === code)
  expect(matching.length, `expected exactly one ${code} issue, got ${JSON.stringify(result.issues)}`).toBeGreaterThan(0)
  return matching[0]
}

describe('reportValidator — golden sample (A05)', () => {
  it('parses pending checklist items in source order and includes both files', () => {
    expect(parsePendingMarkdownItems(SOURCE_A)).toEqual(['Check invoice 842', 'Review quote 317'])
    expect(parsePendingMarkdownItems(SOURCE_B)).toEqual(['Schedule demo 625'])

    const items = parseMarkdownChecklistItems(SOURCE_A)
    expect(items).toEqual([
      { text: 'Check invoice 842', checked: false, line: 1 },
      { text: 'Archive 011', checked: true, line: 2 },
      { text: 'Review quote 317', checked: false, line: 3 }
    ])
    expect(expectedReportLines(goldenSources())).toEqual([
      'a.md: Check invoice 842',
      'a.md: Review quote 317',
      'b.md: Schedule demo 625'
    ])
  })

  it('passes the golden report with expectedLines/actualLines and no issues', () => {
    const result = validateMarkdownReport(goldenSources(), REPORT)
    expect(result.ok).toBe(true)
    expect(result.issues).toEqual([])
    expect(result.noPendingItems).toBe(false)
    expect(result.expectedLines).toEqual([
      'a.md: Check invoice 842',
      'a.md: Review quote 317',
      'b.md: Schedule demo 625'
    ])
    expect(result.actualLines).toEqual(result.expectedLines)
  })

  it('tolerates CRLF and leading/trailing whitespace around the report', () => {
    const crlfReport = `\r\n\r\n   \r\n${REPORT.split('\n').join('\r\n')}\r\n\r\n  `
    const result = validateMarkdownReport(goldenSources(), crlfReport)
    expect(result.ok).toBe(true)
    expect(result.issues).toEqual([])
    expect(result.actualLines).toHaveLength(3)
  })

  it('treats the single space after the colon as optional and trims source names', () => {
    const report = ['a.md:Check invoice 842', 'a.md:Review quote 317', 'b.md:Schedule demo 625'].join('\n')
    const result = validateMarkdownReport(goldenSources(), report)
    expect(result.ok).toBe(true)
  })

  it('supports - * + checklist markers, [x]/[X], and CRLF source files', () => {
    const source = 'intro\r\n- [ ] One\r\n* [x] Done\r\n+ [X] Done too\r\n  - [ ] Two  \r\nnot an item [ ] yes\r\n'
    expect(parsePendingMarkdownItems(source)).toEqual(['One', 'Two'])
    const result = validateMarkdownReport([{ name: '清单.md', content: source }], '清单.md: One\n清单.md: Two')
    expect(result.ok).toBe(true)
  })
})

describe('reportValidator — counterexamples', () => {
  it('reports missing_line with the expected line number and content', () => {
    const report = ['a.md: Check invoice 842', 'b.md: Schedule demo 625'].join('\n')
    const result = validateMarkdownReport(goldenSources(), report)
    expect(result.ok).toBe(false)
    expect(codes(result)).toEqual(['missing_line'])
    const issue = only(result, 'missing_line')
    expect(issue.expectedLine).toBe(2)
    expect(issue.expected).toBe('a.md: Review quote 317')
    expect(issue.message).toContain('Review quote 317')
    expect(issue.message).toContain('a.md')
  })

  it('reports duplicate_line at the repeated report line', () => {
    const report = [REPORT, 'a.md: Check invoice 842'].join('\n')
    const result = validateMarkdownReport(goldenSources(), report)
    expect(result.ok).toBe(false)
    const issue = only(result, 'duplicate_line')
    expect(issue.line).toBe(4)
    expect(issue.actual).toBe('a.md: Check invoice 842')
    expect(issue.expected).toBe('a.md: Check invoice 842')
  })

  it('reports duplicate_line and missing_line when a line replaces another', () => {
    const report = ['a.md: Check invoice 842', 'a.md: Check invoice 842', 'a.md: Review quote 317'].join('\n')
    const result = validateMarkdownReport(goldenSources(), report)
    expect(result.ok).toBe(false)
    const duplicate = only(result, 'duplicate_line')
    expect(duplicate.line).toBe(2)
    const missing = only(result, 'missing_line')
    expect(missing.expectedLine).toBe(3)
    expect(missing.expected).toBe('b.md: Schedule demo 625')
  })

  it('reports wrong_source and points at the expected source', () => {
    const report = ['b.md: Check invoice 842', 'a.md: Review quote 317', 'b.md: Schedule demo 625'].join('\n')
    const result = validateMarkdownReport(goldenSources(), report)
    expect(result.ok).toBe(false)
    const issue = only(result, 'wrong_source')
    expect(issue.line).toBe(1)
    expect(issue.actual).toBe('b.md: Check invoice 842')
    expect(issue.expected).toBe('a.md: Check invoice 842')
    expect(issue.message).toContain('a.md')
    expect(issue.message).toContain('第 1 行')
    // The correct a.md line is also missing.
    const missing = only(result, 'missing_line')
    expect(missing.expected).toBe('a.md: Check invoice 842')
    expect(missing.expectedLine).toBe(1)
  })

  it('reports completed_item_included for completed item text and for [x]/[X] markers', () => {
    const report = [
      'a.md: Check invoice 842',
      'a.md: Archive 011',
      'a.md: Review quote 317',
      'b.md: Schedule demo 625'
    ].join('\n')
    const fromText = validateMarkdownReport(goldenSources(), report)
    expect(fromText.ok).toBe(false)
    const textIssue = only(fromText, 'completed_item_included')
    expect(textIssue.line).toBe(2)
    expect(textIssue.actual).toBe('a.md: Archive 011')

    const withMarker = [
      'a.md: Check invoice 842',
      'a.md: [x] Archive 011',
      'a.md: Review quote 317',
      'b.md: Schedule demo 625'
    ].join('\n')
    const fromMarker = validateMarkdownReport(goldenSources(), withMarker)
    expect(fromMarker.ok).toBe(false)
    const markerIssue = only(fromMarker, 'completed_item_included')
    expect(markerIssue.line).toBe(2)
    expect(markerIssue.message).toContain('[x]')

    const upperMarker = [
      'a.md: Check invoice 842',
      'a.md: [X] Archive 011',
      'a.md: Review quote 317',
      'b.md: Schedule demo 625'
    ].join('\n')
    expect(codes(validateMarkdownReport(goldenSources(), upperMarker))).toContain('completed_item_included')
  })

  it('reports invalid_line_format for lines without a source prefix or colon', () => {
    const result = validateMarkdownReport(
      goldenSources(),
      ['Check invoice 842', 'a.md: Review quote 317', 'b.md: Schedule demo 625'].join('\n')
    )
    expect(result.ok).toBe(false)
    const issue = only(result, 'invalid_line_format')
    expect(issue.line).toBe(1)
    expect(issue.actual).toBe('Check invoice 842')
    expect(issue.message).toContain('缺少来源前缀')

    const noColon = validateMarkdownReport(
      goldenSources(),
      ['a.md', 'a.md: Review quote 317', 'b.md: Schedule demo 625'].join('\n')
    )
    expect(codes(noColon)).toContain('invalid_line_format')

    const emptyText = validateMarkdownReport(
      goldenSources(),
      [': Check invoice 842', 'a.md: Review quote 317', 'b.md: Schedule demo 625'].join('\n')
    )
    expect(codes(emptyText)).toContain('invalid_line_format')

    const colonNoText = validateMarkdownReport(
      goldenSources(),
      ['a.md: ', 'a.md: Review quote 317', 'b.md: Schedule demo 625'].join('\n')
    )
    expect(codes(colonNoText)).toContain('invalid_line_format')
    // The valid lines still count, so only a.md's first line is reported missing.
    expect(colonNoText.issues.filter((i) => i.code === 'invalid_line_format')).toHaveLength(1)
    expect(colonNoText.issues.filter((i) => i.code === 'missing_line')).toHaveLength(1)
  })

  it('reports multiple_checkboxes for checklist syntax or repeated checkbox markers', () => {
    const checklistEcho = validateMarkdownReport(
      goldenSources(),
      ['a.md: - [ ] Check invoice 842', 'a.md: Review quote 317', 'b.md: Schedule demo 625'].join('\n')
    )
    expect(checklistEcho.ok).toBe(false)
    const first = only(checklistEcho, 'multiple_checkboxes')
    expect(first.line).toBe(1)

    const twoMarkers = validateMarkdownReport(
      goldenSources(),
      ['a.md: Check invoice 842 [ ] [x]', 'a.md: Review quote 317', 'b.md: Schedule demo 625'].join('\n')
    )
    expect(twoMarkers.ok).toBe(false)
    expect(only(twoMarkers, 'multiple_checkboxes').line).toBe(1)

    const blankbox = validateMarkdownReport(
      goldenSources(),
      ['a.md: [ ] Check invoice 842', 'a.md: Review quote 317', 'b.md: Schedule demo 625'].join('\n')
    )
    expect(twoMarkers.ok).toBe(false)
    expect(codes(blankbox)).toContain('multiple_checkboxes')
  })

  it('reports order_mismatch when lines are swapped', () => {
    const report = ['b.md: Schedule demo 625', 'a.md: Check invoice 842', 'a.md: Review quote 317'].join('\n')
    const result = validateMarkdownReport(goldenSources(), report)
    expect(result.ok).toBe(false)
    const issue = only(result, 'order_mismatch')
    expect(issue.line).toBe(2)
    expect(issue.actual).toBe('a.md: Check invoice 842')
    expect(issue.expectedLine).toBe(1)
    expect(codes(result)).not.toContain('missing_line')
    expect(codes(result)).not.toContain('unexpected_line')
  })

  it('reports empty_report for empty, whitespace-only or missing reports when pending items exist', () => {
    for (const empty of ['', '   \n\n \t ', null, undefined]) {
      const result = validateMarkdownReport(goldenSources(), empty)
      expect(result.ok).toBe(false)
      expect(codes(result)).toEqual(['empty_report'])
      expect(result.actualLines).toEqual([])
      expect(result.expectedLines).toHaveLength(3)
      expect(result.noPendingItems).toBe(false)
    }
  })

  it('reports unexpected_line for extra report lines (including interior blank lines)', () => {
    const report = [REPORT, 'a.md: Extra invented line'].join('\n')
    const result = validateMarkdownReport(goldenSources(), report)
    expect(result.ok).toBe(false)
    const issue = only(result, 'unexpected_line')
    expect(issue.line).toBe(4)
    expect(issue.actual).toBe('a.md: Extra invented line')

    const withBlank = ['a.md: Check invoice 842', '', 'a.md: Review quote 317', 'b.md: Schedule demo 625'].join('\n')
    const blankResult = validateMarkdownReport(goldenSources(), withBlank)
    expect(blankResult.ok).toBe(false)
    const blankIssue = only(blankResult, 'unexpected_line')
    expect(blankIssue.line).toBe(2)
  })

  it('reports unexpected_line and missing lines when the model claims DONE but content is wrong', () => {
    const doneClaim = fixture('done-claim.md')
    const claimed = validateMarkdownReport(goldenSources(), doneClaim)
    expect(claimed.ok).toBe(false)
    expect(codes(claimed)).toContain('invalid_line_format')
    expect(claimed.issues.filter((i) => i.code === 'missing_line')).toHaveLength(3)

    const halfDone = validateMarkdownReport(goldenSources(), ['a.md: Check invoice 842', 'DONE'].join('\n'))
    expect(halfDone.ok).toBe(false)
    expect(codes(halfDone)).toContain('invalid_line_format')
    expect(halfDone.issues.filter((i) => i.code === 'missing_line').map((i) => i.expectedLine)).toEqual([2, 3])

    const wrongContent = validateMarkdownReport(goldenSources(), 'a.md: Check invoice 999\nb.md: Something else')
    expect(wrongContent.ok).toBe(false)
    expect(codes(wrongContent)).toContain('unexpected_line')
    expect(codes(wrongContent)).toContain('missing_line')
  })

  it('keeps the original line for both missing and misplaced items when a line is missing early', () => {
    const report = ['a.md: Review quote 317', 'b.md: Schedule demo 625'].join('\n')
    const result = validateMarkdownReport(goldenSources(), report)
    expect(result.ok).toBe(false)
    const missing = only(result, 'missing_line')
    expect(missing.expectedLine).toBe(1)
    expect(missing.expected).toBe('a.md: Check invoice 842')
    // Review quote (expected #2) arrives before missing #1, so it is not flagged as out of order.
    expect(codes(result)).not.toContain('order_mismatch')
  })
})

describe('reportValidator — edge fixtures', () => {
  it('keeps identical pending text from two files as separate expected lines', () => {
    const sources: MarkdownSourceInput[] = [
      { name: 'a.md', content: '- [ ] Review quote\n- [ ] Unique A\n' },
      { name: 'b.md', content: '- [ ] Review quote\n' }
    ]
    expect(expectedReportLines(sources)).toEqual(['a.md: Review quote', 'a.md: Unique A', 'b.md: Review quote'])

    const ok = validateMarkdownReport(sources, 'a.md: Review quote\na.md: Unique A\nb.md: Review quote\n')
    expect(ok.ok).toBe(true)

    const missingSecondSource = validateMarkdownReport(sources, 'a.md: Review quote\na.md: Unique A\n')
    expect(missingSecondSource.ok).toBe(false)
    expect(only(missingSecondSource, 'missing_line').expected).toBe('b.md: Review quote')

    const duplicatedSource = validateMarkdownReport(sources, 'a.md: Review quote\na.md: Review quote\na.md: Unique A\n')
    expect(duplicatedSource.ok).toBe(false)
    expect(only(duplicatedSource, 'duplicate_line').line).toBe(2)
    expect(only(duplicatedSource, 'missing_line').expected).toBe('b.md: Review quote')
  })

  it('supports Chinese file names and strips directory prefixes to basename', () => {
    const content = fixture('周报/待办.md')
    const sources: MarkdownSourceInput[] = [{ name: '周报/待办.md', content }]
    expect(normalizeSourceName('周报/待办.md')).toBe('待办.md')
    expect(normalizeSourceName('周报\\待办.md')).toBe('待办.md')
    expect(expectedReportLines(sources)).toEqual(['待办.md: 核对发票 842', '待办.md: 预约演示 625'])

    const report = '待办.md: 核对发票 842\n待办.md: 预约演示 625'
    const result = validateMarkdownReport(sources, report)
    expect(result.ok).toBe(true)
    expect(result.expectedLines).toEqual(['待办.md: 核对发票 842', '待办.md: 预约演示 625'])

    // Writing the full original path in the report is normalized to the same basename.
    const withRawName = validateMarkdownReport(sources, '周报/待办.md: 核对发票 842\n周报/待办.md: 预约演示 625')
    expect(withRawName.ok).toBe(true)

    const missing = validateMarkdownReport(sources, '待办.md: 核对发票 842')
    expect(missing.ok).toBe(false)
    const issue = only(missing, 'missing_line')
    expect(issue.message).toContain('周报/待办.md')
  })

  it('returns noPendingItems when all checklist items are completed and only accepts an empty report', () => {
    const sources: MarkdownSourceInput[] = [{ name: 'all-done.md', content: fixture('all-done.md') }]
    expect(expectedReportLines(sources)).toEqual([])

    for (const empty of ['', '  \n ', null, undefined]) {
      const result = validateMarkdownReport(sources, empty)
      expect(result.ok).toBe(true)
      expect(result.noPendingItems).toBe(true)
      expect(result.expectedLines).toEqual([])
      expect(result.actualLines).toEqual([])
      expect(result.issues).toEqual([])
    }

    const nonEmpty = validateMarkdownReport(sources, 'all-done.md: Archive 011')
    expect(nonEmpty.ok).toBe(false)
    expect(nonEmpty.noPendingItems).toBe(true)
    expect(codes(nonEmpty)).toEqual(['unexpected_content'])
    const issue = only(nonEmpty, 'unexpected_content')
    expect(issue.line).toBe(1)
    expect(issue.message).toContain('没有未完成事项')
  })

  it('treats empty sources as no pending items', () => {
    const empty = validateMarkdownReport([], '')
    expect(empty.ok).toBe(true)
    expect(empty.noPendingItems).toBe(true)

    const withContent = validateMarkdownReport([], 'a.md: Anything')
    expect(withContent.ok).toBe(false)
    expect(codes(withContent)).toEqual(['unexpected_content'])
  })

  it('rejects non-markdown output names with unsupported_format (case-insensitive .md)', () => {
    for (const outputName of ['report.txt', 'report.markdown', 'report', 'report.md.bak']) {
      const result = validateMarkdownReport(goldenSources(), REPORT, { outputName })
      expect(result.ok, outputName).toBe(false)
      expect(result.issues[0].code).toBe('unsupported_format')
      expect(result.issues[0].message).toContain(outputName)
    }

    for (const outputName of ['report.md', 'REPORT.MD', '报告.Md', ' reports/report.md ']) {
      const result = validateMarkdownReport(goldenSources(), REPORT, { outputName })
      expect(result.ok, outputName).toBe(true)
    }
  })
})

describe('reportValidator — input hashes & output file set', () => {
  it('recomputes sha256 and passes when expected input hashes match', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')

    const sources = goldenSources()
    const expectedInputHashes = {
      'a.md': sha256Hex(SOURCE_A),
      'b.md': sha256Hex(SOURCE_B)
    }
    const result = validateMarkdownReport(sources, REPORT, { expectedInputHashes })
    expect(result.ok).toBe(true)
    expect(result.issues).toEqual([])
  })

  it('reports input_changed when a source changed after the task started', () => {
    const sources = goldenSources()
    const expectedInputHashes = {
      'a.md': sha256Hex('- [ ] Check invoice 842\n'),
      'b.md': sha256Hex(SOURCE_B)
    }
    const result = validateMarkdownReport(sources, REPORT, { expectedInputHashes })
    expect(result.ok).toBe(false)
    const issue = only(result, 'input_changed')
    expect(issue.sourceName).toBe('a.md')
    expect(issue.expected).toBe(sha256Hex('- [ ] Check invoice 842\n'))
    expect(issue.actual).toBe(sha256Hex(SOURCE_A))
    expect(issue.message).toContain('a.md')
  })

  it('reports input_changed when an expected source is missing', () => {
    const result = validateMarkdownReport(goldenSources(), REPORT, {
      expectedInputHashes: {
        'a.md': sha256Hex(SOURCE_A),
        'c.md': sha256Hex('- [ ] anything\n')
      }
    })
    expect(result.ok).toBe(false)
    const issue = only(result, 'input_changed')
    expect(issue.sourceName).toBe('c.md')
    expect(issue.message).toContain('缺失')
    // Report lines themselves are still valid.
    expect(codes(result)).toEqual(['input_changed'])
  })

  it('reports input_changed even when the report is otherwise empty / valid', () => {
    const result = validateMarkdownReport([{ name: 'a.md', content: SOURCE_A }], '', {
      expectedInputHashes: { 'a.md': '0'.repeat(64) }
    })
    expect(result.ok).toBe(false)
    expect(codes(result)).toEqual(['input_changed', 'empty_report'])
  })

  it('validates the output file set: exact match passes, extras and missing are reported', () => {
    expect(validateOutputFileSet('report.md', ['report.md']).ok).toBe(true)
    expect(validateOutputFileSet('report.md', ['REPORT.MD']).ok).toBe(true)
    expect(validateOutputFileSet('report.md', ['out/report.md']).ok).toBe(true)
    expect(validateOutputFileSet('report.md', ['out\\report.md']).ok).toBe(true)

    const extra = validateOutputFileSet('report.md', ['report.md', 'notes.txt', 'report.tmp'])
    expect(extra.ok).toBe(false)
    expect(extra.issues.map((i) => i.code)).toEqual(['extra_file', 'extra_file'])
    expect(extra.issues[0].actual).toBe('notes.txt')
    expect(extra.issues[1].actual).toBe('report.tmp')
    expect(extra.issues[0].message).toContain('notes.txt')

    const missing = validateOutputFileSet('report.md', ['other.md'])
    expect(missing.ok).toBe(false)
    expect(missing.issues.map((i) => i.code)).toEqual(['extra_file', 'missing_output'])
    expect(missing.issues[1].message).toContain('report.md')

    const missingOnly = validateOutputFileSet('report.md', [])
    expect(missingOnly.ok).toBe(false)
    expect(missingOnly.issues.map((i) => i.code)).toEqual(['missing_output'])

    expect(validateOutputFileSet('report.md', ['Report.md'], { caseInsensitive: false }).ok).toBe(false)
  })

  it('treats null expected output name as "no file may be written"', () => {
    const none = validateOutputFileSet(null, [])
    expect(none.ok).toBe(true)
    expect(none.issues).toEqual([])

    const unexpected = validateOutputFileSet(null, ['report.md'])
    expect(unexpected.ok).toBe(false)
    expect(unexpected.issues.map((i) => i.code)).toEqual(['extra_file'])
    expect(unexpected.issues[0].actual).toBe('report.md')
  })
})

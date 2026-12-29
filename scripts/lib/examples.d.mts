/** One example marking and the first place that shows it. */
export interface Example {
    scheme: string;
    marking: string;
    file: string;
    line: number;
}
/** The texts a scheme's markings open with, empty when nothing sets them apart in prose. */
export function openings(scheme: object): string[];
/** Every example marking the documents under `root` show, once per scheme and spelling. */
export function readExamples(root: string, schemes: Map<string, { document: object }>): Example[];

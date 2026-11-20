import type { CommandRange, SourceEditModel, SourceList } from './editModel';
import type { SourcePath } from './types';

export function crossNotationCommandText(model: SourceEditModel, path: SourcePath, source: CommandRange, target: SourceList): string {
    if (source.notation === 'json' && !target.array) {
        const object = model.text.slice(source.start, source.end);
        return `${' '.repeat(target.indent)}command ${object}${model.newline}`;
    }
    const line = model.line(source.start);
    const field = model.field(path);
    if (!target.array || !line.code.startsWith('command ') || !field || model.text[field.span.start.offset] !== '{') {
        throw new Error('Moving sugared writer commands into JSON requires an explicit source conversion.');
    }
    const { end, start } = field.span;
    const prefix = model.text.slice(source.start, start.offset);
    const suffix = model.text.slice(end.offset, source.end);
    if (source.leadingStart !== source.start || !/^ *command [\t ]*$/u.test(prefix) || /\S/u.test(suffix)) {
        throw new Error('Moving this raw command into JSON would detach comments. Move it directly in source instead.');
    }
    // Only wrapper trivia changes; the entire authored JSON token stays byte-for-byte.
    return model.text.slice(start.offset, end.offset);
}

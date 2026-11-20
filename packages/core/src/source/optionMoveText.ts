import type { CommandRange, SourceEditModel } from './editModel';
import type { SourceMapping, SourcePath } from './types';

export function crossNotationOptionText(model: SourceEditModel, path: SourcePath, source: CommandRange, target: { array?: SourceMapping; indent: number }): string {
    if (source.notation === 'json' && !target.array) {
        return `${' '.repeat(target.indent)}- option ${model.text.slice(source.start, source.end)}${model.newline}`;
    }
    const line = model.line(source.start);
    const field = model.field(path);
    if (!target.array || !line.code.startsWith('- option ') || !field || model.text[field.span.start.offset] !== '{') {
        throw new Error('Moving sugared writer options into JSON requires an explicit source conversion.');
    }
    const { end, start } = field.span;
    const prefix = model.text.slice(source.start, start.offset);
    const suffix = model.text.slice(end.offset, source.end);
    if (source.leadingStart !== source.start || !/^ *- option [\t ]*$/u.test(prefix) || /\S/u.test(suffix)) {
        throw new Error('Moving this raw option into JSON would detach comments. Move it directly in source instead.');
    }
    // Wrapper trivia may change; the complete authored option token stays exact.
    return model.text.slice(start.offset, end.offset);
}

export function movedRawOptionText(model: SourceEditModel, path: SourcePath, indent: number): string | undefined {
    const range = model.optionRange(path);
    const line = model.line(range.start);
    if (!line.code.startsWith('- option ')) return;
    const field = model.field(path);
    if (!field || model.text[field.span.start.offset] !== '{') throw new Error('This raw option has no safe object range. Edit its source directly.');
    const original = ' '.repeat(range.indent);
    const prefix = ' '.repeat(indent);
    const leading = model.text.slice(range.leadingStart, range.start).split(/(?<=\n)/u).map(comment => {
        if (!comment.trim()) return comment;
        if (!comment.startsWith(original)) throw new Error('This option has outdented comments. Move it directly in source.');
        return prefix + comment.slice(original.length);
    }).join('');
    const wrapper = model.text.slice(range.start, field.span.start.offset);
    if (!wrapper.startsWith(original)) throw new Error('This option has no safe wrapper indentation. Edit its source directly.');
    const text = leading + prefix + wrapper.slice(original.length) + model.text.slice(field.span.start.offset, range.end);
    return text.endsWith('\n') ? text : text + model.newline;
}

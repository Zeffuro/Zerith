import { MAX_VISUAL_DESCRIPTION_LENGTH } from '@zeffuro/zerith-core';
import { useId } from 'react';

import type { useInspectorFieldEditor } from '../../../hooks/useInspectorFieldEditor';

import { FieldError } from '../FieldError';

type Properties = {
    editor: ReturnType<typeof useInspectorFieldEditor>;
    value?: string;
};

export function AlternativeDescriptionField({ editor, value }: Properties) {
    const id = useId();
    const errors = editor.getFieldErrors('altText');
    const errorId = errors.length > 0 ? `${id}-error` : undefined;

    return (
        <div>
            <label htmlFor={id} style={editor.labelStyle}>Alternative description</label>
            <textarea
                aria-describedby={errorId}
                aria-invalid={errors.length > 0 || undefined}
                id={id}
                maxLength={MAX_VISUAL_DESCRIPTION_LENGTH}
                onChange={(event) => editor.handleChange('altText', event.target.value || undefined)}
                rows={2}
                style={{ ...editor.getFieldInputStyle('altText'), fontFamily: 'inherit', resize: 'vertical' }}
                value={value ?? ''}
            />
            {errorId && <div id={errorId}><FieldError errors={errors} /></div>}
        </div>
    );
}

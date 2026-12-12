import { type CSSProperties, type MouseEvent } from 'react';

import { editorTheme as t } from '../../../theme/editorTheme';
import { type ContextMenuAnchor, finishContextMenu, KeyboardContextMenu } from '../KeyboardContextMenu';

export type CommandContextMenuState = (ContextMenuAnchor & {
    canPaste: boolean;
    canPlayFrom: boolean;
    onAction: (action: Action) => void;
    onClose: () => void;
    pathKey: string;
}) | undefined;

type Action =
    | 'addAfter'
    | 'copy'
    | 'delete'
    | 'duplicate'
    | 'paste'
    | 'playFrom';

const ContextRow = ({
    action,
    disabled = false,
    disabledStyle,
    itemStyle,
    label,
    menu,
}: {
    action: Action;
    disabled?: boolean;
    disabledStyle: CSSProperties;
    itemStyle: CSSProperties;
    label: string;
    menu: NonNullable<CommandContextMenuState>;
}) => (
    <button
        disabled={disabled}
        onClick={() => {
            if (disabled) return;
            finishContextMenu(menu);
            menu.onAction(action);
        }}
        onMouseEnter={(event: MouseEvent<HTMLButtonElement>) => {
            if (!disabled) event.currentTarget.style.background = t.bg.hover;
        }}
        onMouseLeave={(event: MouseEvent<HTMLButtonElement>) => {
            event.currentTarget.style.background = 'transparent';
        }}
        style={disabled ? disabledStyle : itemStyle}
        type="button"
    >
        {label}
    </button>
);

export function TimelineCommandContextMenu({
                                               menu,
                                               uiScale,
                                           }: {
    menu: CommandContextMenuState;
    uiScale: number;
}) {
    if (!menu) return;

    const itemStyle: CSSProperties = {
        background: 'transparent',
        border: 'none',
        borderRadius: t.radius.sm,
        color: t.text.normal,
        cursor: 'pointer',
        fontSize: `${12 * uiScale}px`,
        padding: `${6 * uiScale}px ${8 * uiScale}px`,
        textAlign: 'left',
        width: '100%',
    };

    const disabledStyle: CSSProperties = {
        ...itemStyle,
        color: t.text.faint,
        cursor: 'not-allowed',
    };

    return (
        <KeyboardContextMenu
            label="Command actions"
            menu={menu}
            style={{
                background: t.bg.popup,
                border: `1px solid ${t.border.subtle}`,
                borderRadius: t.radius.md,
                boxShadow: t.shadow.popupStrong,
                display: 'flex',
                filter: 'drop-shadow(0 4px 12px rgba(0,0,0,0.4))',
                flexDirection: 'column',
                left: menu.x,
                padding: `${4 * uiScale}px`,
                position: 'fixed',
                top: menu.y,
                width: `${180 * uiScale}px`,
                zIndex: 9999,
            }}
        >
            <ContextRow action="copy" disabledStyle={disabledStyle} itemStyle={itemStyle} label="Copy" menu={menu} />
            <ContextRow action="paste" disabled={!menu.canPaste} disabledStyle={disabledStyle} itemStyle={itemStyle} label="Paste After" menu={menu} />
            <ContextRow action="duplicate" disabledStyle={disabledStyle} itemStyle={itemStyle} label="Duplicate" menu={menu} />
            <ContextRow action="delete" disabledStyle={disabledStyle} itemStyle={itemStyle} label="Delete" menu={menu} />
            <div style={{ background: t.border.subtle, height: 1, margin: `${6 * uiScale}px 0` }} />
            <ContextRow action="addAfter" disabledStyle={disabledStyle} itemStyle={itemStyle} label="Add Command After" menu={menu} />
            <ContextRow action="playFrom" disabled={!menu.canPlayFrom} disabledStyle={disabledStyle} itemStyle={itemStyle} label="Play From Here" menu={menu} />
        </KeyboardContextMenu>
    );
}

/** Renders editor actions as accessible Lucide controls with localized tooltips. */
import type { ReactElement } from 'react';
import { Button, Dropdown, Tooltip, type ButtonProps, type MenuProps } from 'antd';
import {
    ChevronDown,
    CircleDot,
    createLucideIcon,
    Equal,
    Eye,
    EyeOff,
    Link2,
    Magnet,
    Maximize,
    MousePointer2,
    Plus,
    RectangleHorizontal,
    Redo2,
    Ruler,
    Slash,
    Trash2,
    Undo2,
    type LucideIcon,
} from 'lucide-react';
import type { Commands } from './commands';
import type { Panel } from './dialog';
import type { ArcMode, Tool } from './interaction';
import type { Messages } from './localization';

type IconActionProps = Pick<
    ButtonProps,
    | 'block'
    | 'color'
    | 'variant'
    | 'disabled'
    | 'ghost'
    | 'onClick'
    | 'size'
    | 'type'
    | 'aria-pressed'
    | 'aria-disabled'
> & {
    icon: LucideIcon;
    label: string;
    caption?: string;
    description?: string;
};

/** Provides one accessible name and a tooltip, even when the button is disabled. */
export function IconAction({
    icon: Icon,
    label,
    caption,
    description,
    block = false,
    ...props
}: IconActionProps): ReactElement {
    return (
        <Tooltip
            trigger={['hover', 'focus']}
            title={
                description ? (
                    <>
                        <div className="font-semibold">{label}</div>
                        <div>{description}</div>
                    </>
                ) : (
                    label
                )
            }
        >
            <span className={block ? 'flex' : 'inline-flex'}>
                <Button
                    {...props}
                    block={block}
                    aria-label={label}
                    className={
                        caption
                            ? `h-auto! flex-col! gap-0.5! py-1! ${
                                  block
                                      ? 'min-h-12 min-w-0 whitespace-normal! px-1! aria-disabled:opacity-60'
                                      : 'min-w-12 px-2!'
                              }`
                            : ''
                    }
                    icon={<Icon size={18} aria-hidden="true" />}
                >
                    {caption && <span className="text-xs">{caption}</span>}
                </Button>
            </span>
        </Tooltip>
    );
}

type ToolButton = { tool: Tool; icon: LucideIcon };
const tools: readonly ToolButton[] = [
    { tool: 'select', icon: MousePointer2 },
    { tool: 'line', icon: Slash },
    { tool: 'rectangle', icon: RectangleHorizontal },
    { tool: 'point', icon: Plus },
    { tool: 'circle', icon: CircleDot },
];
const arcModes: Readonly<Record<ArcMode, LucideIcon>> = {
    threePoint: createLucideIcon('ThreePointArc', [
        ['path', { key: 'arc', d: 'M4 20A16 16 0 0 1 20 4' }],
        ['circle', { key: 'start', cx: 4, cy: 20, r: 1, fill: 'currentColor' }],
        ['circle', { key: 'end', cx: 20, cy: 4, r: 1, fill: 'currentColor' }],
        ['circle', { key: 'through', cx: 8.7, cy: 8.7, r: 1, fill: 'currentColor' }],
    ]),
    center: createLucideIcon('CenterArc', [
        ['path', { key: 'arc', d: 'M4 20A16 16 0 0 1 20 4' }],
        ['circle', { key: 'start', cx: 4, cy: 20, r: 1, fill: 'currentColor' }],
        ['circle', { key: 'end', cx: 20, cy: 4, r: 1, fill: 'currentColor' }],
        ['circle', { key: 'center', cx: 20, cy: 20, r: 1, fill: 'currentColor' }],
    ]),
};

/** Separates toolbar action groups. */
function Separator(): ReactElement {
    return <span aria-orientation="vertical" role="separator" className="mx-1 h-6 border-l border-slate-200" />;
}

type Props = {
    cmd: Commands;
    tool: Tool;
    selectTool: (tool: Tool) => void;
    arcMode: ArcMode;
    selectArcMode: (mode: ArcMode) => void;
    panel: Panel | undefined;
    show: (panel: Panel) => void;
    canDelete: boolean;
    discard: () => void;
    snap: boolean;
    toggleSnap: () => void;
    showConstraints: boolean;
    showDimensions: boolean;
    toggleConstraints: () => void;
    toggleDimensions: () => void;
    fit: () => void;
    text: Messages;
};

/** Keeps short captions on drawing tools and full descriptions in tooltips. */
export function EditorToolbar({
    cmd,
    tool,
    selectTool,
    arcMode,
    selectArcMode,
    panel,
    show,
    canDelete,
    discard,
    snap,
    toggleSnap,
    showConstraints,
    showDimensions,
    toggleConstraints,
    toggleDimensions,
    fit,
    text,
}: Props): ReactElement {
    const drawing: boolean = panel !== 'geometry' && panel !== 'dimension';
    const arcActive: boolean = drawing && tool === 'arc';
    const modes: readonly ArcMode[] = ['threePoint', 'center'];
    const arcMenu: MenuProps = {
        selectable: true,
        selectedKeys: [arcMode],
        items: modes.map((mode: ArcMode): NonNullable<MenuProps['items']>[number] => {
            const Icon: LucideIcon = arcModes[mode];
            return {
                key: mode,
                label: text.arc[mode],
                icon: <Icon size={18} aria-hidden="true" />,
                onClick: (): void => selectArcMode(mode),
            };
        }),
    };
    return (
        <nav className="flex flex-wrap items-center gap-1 border-b border-slate-200 px-2 py-1">
            <IconAction
                type="text"
                icon={Undo2}
                label={text.app.undo}
                disabled={!cmd.canUndo}
                onClick={(): void => cmd.undo()}
            />
            <IconAction
                type="text"
                icon={Redo2}
                label={text.app.redo}
                disabled={!cmd.canRedo}
                onClick={(): void => cmd.redo()}
            />
            <IconAction
                type="text"
                icon={Trash2}
                label={text.app.delete}
                disabled={!canDelete || cmd.active}
                onClick={discard}
            />
            <Separator />
            <IconAction
                icon={Equal}
                label={text.panels.expressions}
                caption={text.toolbar.expressions}
                type={panel === 'expressions' ? 'primary' : 'text'}
                aria-pressed={panel === 'expressions'}
                disabled={cmd.active}
                onClick={(): void => show('expressions')}
            />
            <Separator />
            {tools.map(({ tool: key, icon }: ToolButton): ReactElement => (
                <IconAction
                    key={key}
                    icon={icon}
                    label={text.tools[key]}
                    caption={key === 'rectangle' ? text.toolbar.rectangle : text.tools[key]}
                    type={drawing && tool === key ? 'primary' : 'text'}
                    aria-pressed={drawing && tool === key}
                    onClick={(): void => selectTool(key)}
                />
            ))}
            <div className="inline-flex flex-col items-center">
                <IconAction
                    icon={arcModes[arcMode]}
                    label={text.tools.arc}
                    caption={text.tools.arc}
                    description={text.arc[arcMode]}
                    type={arcActive ? 'primary' : 'text'}
                    aria-pressed={arcActive}
                    onClick={(): void => selectTool('arc')}
                />
                <Dropdown trigger={['click']} menu={arcMenu} placement="bottomLeft">
                    <Button
                        type="text"
                        size="small"
                        className="h-4! min-w-7! px-0!"
                        aria-haspopup="menu"
                        aria-label={text.arc.menu}
                        icon={<ChevronDown size={12} aria-hidden="true" />}
                    />
                </Dropdown>
            </div>
            <Separator />
            <IconAction
                icon={Link2}
                label={text.panels.geometry}
                caption={text.toolbar.geometry}
                type={panel === 'geometry' ? 'primary' : 'text'}
                aria-pressed={panel === 'geometry'}
                disabled={cmd.active}
                onClick={(): void => show('geometry')}
            />
            <IconAction
                icon={Ruler}
                label={text.panels.dimension}
                caption={text.toolbar.dimension}
                description={text.dimension.hint}
                type={panel === 'dimension' ? 'primary' : 'text'}
                aria-pressed={panel === 'dimension'}
                disabled={cmd.active}
                onClick={(): void => show('dimension')}
            />
            <IconAction
                icon={showConstraints ? Eye : EyeOff}
                label={text.toolbar.showConstraints}
                caption={text.toolbar.showConstraints}
                type={showConstraints ? 'primary' : 'text'}
                aria-pressed={showConstraints}
                onClick={toggleConstraints}
            />
            <IconAction
                icon={showDimensions ? Eye : EyeOff}
                label={text.toolbar.showDimensions}
                caption={text.toolbar.showDimensions}
                type={showDimensions ? 'primary' : 'text'}
                aria-pressed={showDimensions}
                onClick={toggleDimensions}
            />
            <Separator />
            <div className="ml-auto flex items-center gap-1">
                <IconAction
                    type={snap ? 'primary' : 'text'}
                    icon={Magnet}
                    label={text.app.snap}
                    aria-pressed={snap}
                    onClick={toggleSnap}
                />
                <IconAction type="text" icon={Maximize} label={text.app.fit} onClick={fit} />
            </div>
        </nav>
    );
}

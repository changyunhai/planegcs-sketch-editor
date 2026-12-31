/** Provides a draggable modal frame shared by editor dialogs. */
import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Modal } from 'antd';
import Draggable from 'react-draggable';
import './dialog.scss';

/** Renders a floating tool panel or a modal dialog without inspecting the translated title. */
export function DraggableModal({
    title,
    floating,
    close,
    children,
    container,
}: {
    title: string;
    floating: boolean;
    close: () => void;
    children: ReactNode;
    container: HTMLElement | null;
}): ReactElement {
    const nodeRef = useRef<HTMLDivElement>(null);
    const handleRef = useRef<HTMLDivElement>(null);
    const [bounds, setBounds] = useState({ left: 0, right: 0, top: 0, bottom: 0 });
    return (
        <Modal
            open
            title={
                <div ref={handleRef} className="sketch-dialog-handle">
                    {title}
                </div>
            }
            footer={null}
            onCancel={close}
            mask={!floating}
            getContainer={container ?? document.body}
            wrapClassName={container ? 'sketch-panel sketch-panel-anchored' : floating ? 'sketch-panel' : ''}
            width={floating ? 320 : 640}
            styles={
                floating
                    ? {
                          container: { padding: 10 },
                          header: { marginBottom: 6 },
                          body: { maxHeight: '60dvh', overflow: 'auto', padding: 2 },
                      }
                    : { body: { maxHeight: '60dvh', overflow: 'auto', padding: 2 } }
            }
            modalRender={(content) => (
                <Draggable
                    nodeRef={nodeRef}
                    handle=".sketch-dialog-handle"
                    bounds={bounds}
                    enableUserSelectHack={false}
                    onStart={(_, { x, y }) => {
                        const handle = handleRef.current;
                        const dialog = handle?.closest('.ant-modal');
                        if (!handle || !dialog) {
                            return false;
                        }
                        const header = handle.getBoundingClientRect();
                        const frame = dialog.getBoundingClientRect();
                        const { clientWidth, clientHeight } = document.documentElement;
                        const area: DOMRect | undefined = container?.getBoundingClientRect();
                        setBounds({
                            left: x + (area?.left ?? 0) - frame.left,
                            right: x + Math.max(0, (area?.right ?? clientWidth) - frame.right),
                            top: y + (area?.top ?? 0) - frame.top,
                            bottom:
                                y + Math.max(0, (area?.bottom ?? clientHeight) - Math.max(header.bottom, frame.bottom)),
                        });
                    }}
                >
                    <div ref={nodeRef}>{content}</div>
                </Draggable>
            )}
        >
            {children}
        </Modal>
    );
}

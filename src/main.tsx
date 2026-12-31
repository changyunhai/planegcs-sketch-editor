/** Loads the solver and renders startup status in the default language. */
import { createRoot } from 'react-dom/client';
import { make_gcs_wrapper } from '@salusoft89/planegcs';
import wasm from '@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url';
import { Commands } from './commands';
import { App } from './App';
import { defaultLanguage, formatText, messages, type Messages } from './localization';
import './style.css';

const host: HTMLElement = document.getElementById('root')!;
const text: Messages = messages[defaultLanguage];
document.title = text.app.title;
host.textContent = text.app.loading;
make_gcs_wrapper(wasm)
    .then((gcs) => {
        const root = createRoot(host);
        root.render(<App cmd={new Commands(gcs)} />);
        function dispose() {
            root.unmount();
            gcs.destroy_gcs_module();
            window.removeEventListener('pagehide', onHide);
        }
        function onHide(e: PageTransitionEvent) {
            if (!e.persisted) {
                dispose();
            }
        }
        window.addEventListener('pagehide', onHide);
        import.meta.hot?.dispose(dispose);
    })
    .catch((error: unknown): void => {
        host.textContent = formatText(text.app.loadFailed, { detail: String(error) });
    });

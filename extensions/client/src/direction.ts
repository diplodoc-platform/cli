import {Template} from '@diplodoc/cli/lib/template';

export function cliDocumentDirection(lang: string): 'ltr' | 'rtl' {
    // The public CLI template owns its language policy; the static host must use the same one.
    const template = new Template('index.html' as ConstructorParameters<typeof Template>[0], lang);
    return template.isRTL ? 'rtl' : 'ltr';
}

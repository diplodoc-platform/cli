import {Button, TextInput} from '@gravity-ui/uikit';

import styles from './local-search-form.module.css';

export function LocalSearchForm({href, lang}: {href: string; lang: 'ru' | 'en'}) {
    const label = lang === 'ru' ? 'Поиск по документации' : 'Search documentation';

    return (
        <form action={href} method="get" className={styles.form} role="search" aria-label={label}>
            <TextInput
                className={styles.input}
                name="query"
                type="search"
                placeholder={label}
                controlProps={{'aria-label': label, required: true}}
            />
            <Button type="submit" view="normal">
                {lang === 'ru' ? 'Найти' : 'Search'}
            </Button>
        </form>
    );
}

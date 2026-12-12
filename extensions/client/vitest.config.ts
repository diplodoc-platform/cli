import {defineConfig} from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'node',
        server: {
            deps: {
                inline: [
                    /@diplodoc\/(?:client-next|components)(?:$|\/)/,
                    /@gravity-ui\/(?!date-utils(?:$|\/))/,
                ],
            },
        },
    },
});

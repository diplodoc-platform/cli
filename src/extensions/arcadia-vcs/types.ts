import type {VcsServiceConfig} from '@diplodoc/cli/lib/vcs';

export interface LogConfig {
    vcs: {
        scopes?: string[];
        initialCommit?: string;
    };
    mtimes?: Partial<VcsServiceConfig['mtimes']>;
    authors?: {
        ignore?: string[];
    };
    contributors?: {
        ignore?: string[];
    };
}

export type Config = {
    mtimes: VcsServiceConfig['mtimes'];
    authors: {
        enabled: true;
        ignore?: string[];
    };
    contributors: {
        enabled: true;
        ignore?: string[];
    };
    vcs: {
        enabled: boolean;
        scopes: string[];
        initialCommit?: string;
    };
};

export type Args = {
    vcsInitialCommit: string;
    vcsScopes: string[];
};

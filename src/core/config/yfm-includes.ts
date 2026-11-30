import {dirname} from 'node:path';
import {isPlainObject} from 'lodash';

import {parseYamlWithIncludes} from '../utils/yaml-includes';

export function parseYfmConfig(content: string, path: string) {
    try {
        const {data, hasIncludes} = parseYamlWithIncludes(content, path, dirname(path));
        if (hasIncludes && !isPlainObject(data)) {
            throw new Error('The project config must be a YAML mapping');
        }

        return {data: data as Hash, hasIncludes};
    } catch (error) {
        // An absent fragment must not trigger the optional root .yfm fallback.
        throw new Error(`Failed to load ${path}: ${(error as Error).message}`);
    }
}

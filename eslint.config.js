import tseslint from 'typescript-eslint';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import expoConfig from 'eslint-config-expo/flat.js';


export default tseslint.config([
    tseslint.configs.recommended,
    expoConfig,
    eslintPluginPrettierRecommended,
    {
        ignores: [
            '**/node_modules/**',
            '**/dist/**',
            '/.expo/**',
            // Vendored upstream checkouts (Hydra/Voyager) for reference only — gitignored.
            '.reference/**',
            '**/external/**',
            'app.config.ts',
            'babel.config.js',
            '**/constants/documentation.ts',
        ],
    },
    {
        rules: {
            // Ensures props and state inside functions are always up-to-date
            'react-hooks/exhaustive-deps': 'warn',
            'no-new': 'off',
            'react-hooks/exhaustive-deps': 'off',
            'react/no-unescaped-entities': 'off',
            'react/display-name': 'off',
            '@typescript-eslint/no-explicit-any': 'off',
            '@typescript-eslint/no-unused-vars': [
                'warn',
                {
                    'args': 'all',
                    'argsIgnorePattern': '^_',
                    'caughtErrors': 'all',
                    'caughtErrorsIgnorePattern': '^_',
                    'destructuredArrayIgnorePattern': '^_',
                    'varsIgnorePattern': '^_',
                    'ignoreRestSiblings': true
                }
            ],
            'prettier/prettier': [
                'error',
                {
                    'endOfLine': 'auto'
                }
            ]
        }
    },
    {
        // Design-token guard (janus/ui/theme.tsx). Colours come from
        // useTheme().colors / withAlpha(); text sizes from t.type.*. Fixed
        // media/shadow colours live as named constants in janus/ui/mediaColors.ts.
        // "error": janus/ui reached zero violations when this guard landed.
        files: ['janus/ui/**/*.{ts,tsx}'],
        ignores: [
            '**/__tests__/**',
            '**/*.test.{ts,tsx}',
            'janus/ui/theme.tsx',
            'janus/ui/mediaColors.ts',
        ],
        rules: {
            'no-restricted-syntax': [
                'error',
                {
                    // { color: "#fff" }, { backgroundColor: cond ? "#000" : … }
                    selector:
                        "Property[key.name=/^(color|[a-zA-Z]+Color)$/] Literal[value=/^#[0-9a-fA-F]{3,8}$|^rgba?\\(/]",
                    message:
                        'Hard-coded colour in a style: use a theme token (t.colors.*, withAlpha(token, a)) or a named constant from janus/ui/mediaColors.ts.',
                },
                {
                    // { color: `rgba(${r},…)` }
                    selector:
                        'Property[key.name=/^(color|[a-zA-Z]+Color)$/] TemplateElement[value.raw=/rgba?\\(/]',
                    message:
                        'Hard-coded colour in a style: use a theme token (t.colors.*, withAlpha(token, a)) or a named constant from janus/ui/mediaColors.ts.',
                },
                {
                    // <Ionicons color="#fff" /> / color={"#fff"} / color={x ? "#fff" : …}
                    selector:
                        "JSXAttribute[name.name=/^(color|[a-zA-Z]+Color)$/] Literal[value=/^#[0-9a-fA-F]{3,8}$|^rgba?\\(/]",
                    message:
                        'Hard-coded colour prop: use a theme token (t.colors.*, withAlpha(token, a)) or a named constant from janus/ui/mediaColors.ts.',
                },
                {
                    // { fontSize: 13 } / { fontSize: big ? 15 : 13 }
                    selector:
                        "Property[key.name='fontSize'] > Literal, Property[key.name='fontSize'] > ConditionalExpression > Literal",
                    message:
                        'Literal fontSize: use a t.type.* style (it follows the in-app font scale) or derive from one, and cap Dynamic Type via maxFontSizeMultiplier / JText.',
                },
            ],
        },
    },
]);

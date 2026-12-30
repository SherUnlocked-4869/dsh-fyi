# Third-party notices and references

FYI's input-suggestion feature is independently implemented for this project. Its design and DSH integration were informed by the open-source projects below. Their MIT license notices are retained here to acknowledge the reference implementations.

## dsh-composer-predictions

- Repository: https://github.com/Stijnus/dsh-composer-predictions
- Role: primary reference for the DeepSeek Harness 0.4 `conversation.input.overlay` ghost-text placement, composer placeholder handoff, and Tab acceptance through `InputActions.insertText`.

```text
MIT License

Copyright (c) 2026 dsh-composer-predictions contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## dsh-plugin-composer-predictions

- Repository: https://github.com/boshihaihai/dsh-plugin-composer-predictions
- Role: reference for the empty-composer-only behavior, silent model failures, preservation of the host placeholder, and next-message prompt safety constraints.

```text
MIT License

Copyright (c) 2026 dsh-plugin-composer-predictions contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Other reviewed projects

These were reviewed for interaction behavior only; no code was copied from them:

- https://github.com/Amir-Bazylkhanov/dsh-composer-prediction
- https://github.com/linhay-dsh-community/dsh-composer-prediction
- https://github.com/CherryHQ/cherry-studio/pull/24506
- https://github.com/yc-software/qm/pull/3358
- https://github.com/openai/codex (Composer predictions behavior)

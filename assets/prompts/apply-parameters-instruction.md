# "Apply" parameters instruction

What the Apply button in the Parameters panel and the editor's Parameters tab sends into the artifact's chat (spec 09) for the values Unframed could not write into the file itself, such as a default set by an expression or a variable. It is the message DialKit's own Copy button put on the clipboard, with the hook named `unframed.dials` and the artifact named. `<name>` is the declaration's announced name, `<kind>` is `page` or `motion`, `<title>` the artifact's title, and `<values>` those values as JSON with two-space indents, one key per parameter path (`scene.speed`), the way DialKit copies them.

````text
Update the unframed.dials configuration for "<name>" on the <kind> "<title>" with these values:

```json
<values>
```

Apply these values as the new defaults in the unframed.dials call. Keep each parameter's description and condition.
````

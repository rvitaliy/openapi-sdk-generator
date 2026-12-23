import ts from 'typescript';

function evaluationAssignment(
  statement: ts.Statement,
): { name: string; value: ts.Expression } | undefined {
  if (ts.isExpressionStatement(statement) === false) return undefined;
  const { expression } = statement;
  if (
    ts.isBinaryExpression(expression) === false ||
    expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    ts.isPropertyAccessExpression(expression.left) === false ||
    ts.isIdentifier(expression.left.expression) === false ||
    expression.left.name.text !== 'evaluated'
  )
    return undefined;
  return { name: expression.left.expression.text, value: expression.right };
}

function variableDeclaration(statement: ts.VariableStatement): {
  initializer: ts.Expression;
  name: ts.Identifier;
} {
  const [declaration] = statement.declarationList.declarations;
  if (
    statement.declarationList.declarations.length !== 1 ||
    declaration?.initializer === undefined ||
    ts.isIdentifier(declaration.name) === false
  )
    throw new Error('Unsupported declaration in Ajv standalone validator code');
  return { initializer: declaration.initializer, name: declaration.name };
}

function renderVariable(
  statement: ts.VariableStatement,
  file: ts.SourceFile,
  validatorNames: ReadonlyMap<string, string>,
): string {
  const { initializer, name } = variableDeclaration(statement);
  if (statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) === true) {
    return `export { ${initializer.getText(file)} as ${name.text} };`;
  }

  if (ts.isObjectLiteralExpression(initializer) === true) {
    const [property] = initializer.properties;
    if (
      initializer.properties.length === 1 &&
      property !== undefined &&
      ts.isPropertyAssignment(property) === true &&
      ts.isIdentifier(property.name) === true &&
      property.name.text === 'validate' &&
      ts.isIdentifier(property.initializer) === true &&
      validatorNames.has(property.initializer.text) === true
    ) {
      // Ajv uses these wrappers for forward references in recursive schemas.
      return `export const ${name.text} = { get validate() { return ${property.initializer.text}; } };`;
    }
    return `export ${statement.getText(file)}`;
  }

  // Runtime helpers and regular expressions can be discarded alongside their validator.
  return `export const ${name.text} = /* @__PURE__ */ (() => (${initializer.getText(file)}))();`;
}

function createProgram(file: ts.SourceFile): ts.Program {
  const options: ts.CompilerOptions = { allowJs: true, noLib: true, noResolve: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name) => (name === file.fileName ? file : undefined);
  return ts.createProgram([file.fileName], options, host);
}

export function splitValidatorSource(source: string): ReadonlyMap<string, string> {
  const file = ts.createSourceFile('validators.js', source, ts.ScriptTarget.ESNext, true);
  const checker = createProgram(file).getTypeChecker();
  const topLevel = new Map<string, ts.Symbol>();
  for (const statement of file.statements) {
    const name =
      ts.isFunctionDeclaration(statement) === true
        ? statement.name
        : ts.isVariableStatement(statement) === true
          ? variableDeclaration(statement).name
          : undefined;
    const symbol = name === undefined ? undefined : checker.getSymbolAtLocation(name);
    if (name !== undefined && symbol !== undefined) topLevel.set(name.text, symbol);
  }

  const evaluated = new Map(
    file.statements.flatMap((statement) => {
      const assignment = evaluationAssignment(statement);
      return assignment === undefined ? [] : [[assignment.name, assignment.value.getText(file)]];
    }),
  );

  const modules = new Map<string, string>();
  for (const statement of file.statements) {
    let name: string;
    let definition: string;
    if (ts.isFunctionDeclaration(statement) === true) {
      if (statement.name === undefined) throw new Error('Unsupported anonymous Ajv validator');
      name = statement.name.text;
      const evaluatedMetadata = evaluated.get(name);
      // Keep Ajv's per-function metadata without a top-level mutation of the function binding.
      definition =
        evaluatedMetadata === undefined
          ? `export ${statement.getText(file)}`
          : `export const ${name} = /* @__PURE__ */ Object.assign(${statement.getText(file)}, { evaluated: ${evaluatedMetadata} });`;
    } else if (ts.isVariableStatement(statement) === true) {
      name = variableDeclaration(statement).name.text;
      definition = renderVariable(statement, file, evaluated);
    } else if (
      evaluationAssignment(statement) !== undefined ||
      (ts.isExpressionStatement(statement) === true &&
        ts.isStringLiteral(statement.expression) === true)
    ) {
      continue;
    } else {
      throw new Error('Unsupported statement in Ajv standalone validator code');
    }

    // esbuild sees the dependency closure of each validator entry when bindings live in
    // separate modules. Use bound identifiers to distinguish schema data from code references.
    const dependencies = new Set<string>();
    function collectDependencies(node: ts.Node): void {
      if (ts.isIdentifier(node) === true && node.text !== name) {
        const topLevelSymbol = topLevel.get(node.text);
        if (topLevelSymbol !== undefined && checker.getSymbolAtLocation(node) === topLevelSymbol)
          dependencies.add(node.text);
      }
      ts.forEachChild(node, collectDependencies);
    }
    collectDependencies(statement);
    const imports = [...dependencies].map((id) => `import { ${id} } from 'validator:${id}';\n`);
    modules.set(name, imports.join('') + definition);
  }
  return modules;
}

export function cleanValidatorBundle(source: string): string {
  const file = ts.createSourceFile('generated-validator.mjs', source, ts.ScriptTarget.ESNext);
  const parts: string[] = [];
  let retainedFrom = 0;
  const removeLine = (start: number, end: number) => {
    if (
      start < retainedFrom ||
      (start !== 0 && source[start - 1] !== '\n') ||
      (end !== source.length && source[end] !== '\n')
    )
      return;
    parts.push(source.slice(retainedFrom, start));
    retainedFrom = end === source.length ? end : end + 1;
  };

  for (const statement of file.statements) {
    for (const comment of ts.getLeadingCommentRanges(source, statement.getFullStart()) ?? []) {
      if (
        comment.kind === ts.SyntaxKind.SingleLineCommentTrivia &&
        source.startsWith('// openapi-validator-binding:', comment.pos) === true
      )
        removeLine(comment.pos, comment.end);
    }
    if (
      ts.isImportDeclaration(statement) === true &&
      statement.importClause === undefined &&
      statement.attributes === undefined &&
      ts.isStringLiteral(statement.moduleSpecifier) === true &&
      /^\.\/chunk-[A-Z0-9]+\.mjs$/u.test(statement.moduleSpecifier.text) === true
    )
      removeLine(statement.getStart(file), statement.end);
  }
  parts.push(source.slice(retainedFrom));
  return parts.join('');
}

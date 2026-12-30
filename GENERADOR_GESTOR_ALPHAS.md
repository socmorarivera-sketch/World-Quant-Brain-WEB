# Generador y gestor de Alphas

## Objetivo

`wqb_alpha_generator.py` incorpora generación reproducible y gestión trazable de expresiones Alpha, conectada con `AlphaExperimentMemory` y `FeedbackIngestor`. No sustituye los módulos cuantitativos 1–6: genera candidatos que pueden evaluarse posteriormente mediante el pipeline existente.

## Generación

`AlphaGenerator` recibe una lista explícita de campos/factores disponibles y horizontes (`lookbacks`). Genera familias transparentes:

- Momentum: `rank(ts_delta(campo, n))`.
- Reversión: `rank(-ts_delta(campo, n))`.
- Desviación relativa: `rank(ts_zscore(campo, n))`.
- Nivel suavizado: `rank(ts_mean(campo, n))`.
- Volatilidad: `rank(ts_std_dev(campo, n))`.
- Ranking temporal: `ts_rank(campo, n)`.
- Correlación entre factores: `rank(ts_corr(campo_1, campo_2, n))`.

Los operadores están en una lista explícita y ampliable. Los nombres de campos deben proceder del conjunto de datos o del catálogo de factores que se suministre; el generador no inventa campos.

## Validación

El parser local comprueba tokens, paréntesis, campos declarados, operadores permitidos y aridad. Esto es validación sintáctica local, no certificación de compatibilidad ni de rendimiento en BRAIN. El catálogo habilitado y las restricciones de cada región/universo deben confirmarse mediante la plataforma antes de enviar simulaciones.

## Gestión

`AlphaManager` registra cada candidato en `AlphaExperimentMemory` y mantiene un registro SQLite de:

- identidad estable de expresión + configuración;
- configuración BRAIN;
- Alpha padre, operación de modificación y versión en la genealogía;
- estado del ciclo de vida (`GENERATED`, `EXPORTED`, `SIMULATED`, `CERTIFIED`, `REJECTED`, `RETIRED`).

Las transiciones de estado son explícitas; no se permite saltar directamente de `GENERATED` a `CERTIFIED`. Las evaluaciones continúan almacenándose en el historial append-only de la memoria experimental.

## Ejemplo mínimo

```python
from wqb_memory import AlphaExperimentMemory
from wqb_alpha_generator import AlphaGenerator, AlphaManager

memory = AlphaExperimentMemory("world_quant_brain_memory.sqlite")
manager = AlphaManager(memory, "world_quant_brain_alphas.sqlite")
generator = AlphaGenerator(fields=["close", "volume", "returns"], lookbacks=[5, 10, 20, 60])

for candidate in generator.generate():
    manager.register(candidate.expression, config={"region": "USA", "universe": "TOP3000", "delay": 1},
                     operation=candidate.family)

candidates = manager.list_alphas(status="GENERATED")
```

Para mutar un candidato, se usa `generator.mutate_lookback(candidate, nuevo_horizonte)` y se registra el resultado con `parent_id` igual al identificador del padre. El gestor conserva la genealogía.

## Límites deliberados

- No se incluyen umbrales inventados de Sharpe/Fitness/Turnover.
- No se envían expresiones automáticamente a BRAIN ni se simulan sin autorización.
- No se afirma que todos los operadores del catálogo local estén habilitados en cada cuenta. La aceptación final requiere validación en BRAIN.
- La generación actual es un punto de partida controlado de familias de factores; el Meta-Learner posterior podrá priorizar familias/horizontes usando el historial de mercado y BRAIN sin borrar la trazabilidad.

# Meta-Learner — World Quant Brain

## Función

El Meta-Learner consume el historial append-only de `wqb_memory.py` y la genealogía de `wqb_alpha_generator.py`. Convierte las evaluaciones históricas en recomendaciones para orientar la siguiente generación de Alphas.

## Dos canales de evidencia, sin mezcla

- `source="MARKET"`: métricas de mercado importadas por `FeedbackIngestor.ingest_market_export`.
- `source="BRAIN"`: métricas de simulación/evaluación importadas por `FeedbackIngestor.ingest_brain_export`.

Cada ejecución analiza una sola fuente. No se suman Sharpe/Fitness de BRAIN con retornos o drawdowns de mercado.

## Comparabilidad

1. La métrica objetivo y su dirección (`max`/`min`) deben declararse explícitamente.
2. Los pesos deben ser positivos y se normalizan a suma uno.
3. Se calculan percentiles transversales por fecha, no entre fechas distintas.
4. Se separan cohortes por región, universo, delay, decay, neutralización, truncation e instrument_type cuando esos campos están disponibles.
5. Cada Alpha aporta una media al resumen de familia/factor/transformación; repetir observaciones de una Alpha no aumenta el número de Alphas independientes.

## Decisiones

- `EXPLORE_MORE`: límite inferior del intervalo descriptivo por encima de 0.50.
- `KEEP_EXPLORING`: evidencia no concluyente.
- `MODIFY_OR_DEPRIORITIZE`: límite superior por debajo de 0.50.
- `DISCARD_CANDIDATE`: límite superior por debajo de `discard_below` (por defecto 0.25). Es una recomendación de revisión; no elimina ni cambia el estado en el gestor.
- `INSUFFICIENT_EVIDENCE`: muestra insuficiente.

El umbral `discard_below` es configurable y no representa un criterio oficial de WorldQuant BRAIN. Los intervalos son aproximaciones descriptivas; no corrigen dependencia serial, selección múltiple ni sesgo de supervivencia. Ninguna decisión sustituye el Fama-MacBeth, la validación out-of-sample ni los filtros de BRAIN.

## Uso

```python
from wqb_memory import AlphaExperimentMemory
from wqb_alpha_generator import AlphaManager
from wqb_meta_learner import MetaLearner

memory = AlphaExperimentMemory("world_quant_brain_memory.sqlite")
manager = AlphaManager(memory, "world_quant_brain_alphas.sqlite")
learner = MetaLearner(memory, manager)

brain = learner.analyze(
    source="BRAIN",
    metrics={
        "sharpe": {"weight": 0.6, "direction": "max"},
        "fitness": {"weight": 0.4, "direction": "max"},
    },
    min_alphas=5,
    min_evaluations=3,
)

market = learner.analyze(
    source="MARKET",
    metrics={"forward_return": {"weight": 1.0, "direction": "max"}},
    min_alphas=5,
    min_evaluations=3,
)
```

Para que el análisis por familia/factor tenga trazabilidad, registrar candidatos con `AlphaManager.register_candidate(AlphaCandidate(...), config=...)`. Las expresiones importadas externamente siguen analizándose; cuando no tengan metadatos de familia se infiere una familia aproximada a partir de los operadores.

## Estado

Componente implementado como recomendador analítico. Todavía no ejecuta mutaciones automáticamente ni controla el ciclo de simulación de BRAIN; esas acciones corresponden al orquestador y al adaptador de plataforma.

## Integración con el generador: ciclo de aprendizaje

`wqb_learning_loop.py` conecta `MetaLearner`, `AlphaGenerator` y `AlphaManager` mediante `AlphaLearningLoop`. El método `propose()`:

1. Analiza una única fuente (`MARKET` o `BRAIN`) con un perfil explícito de métricas.
2. Exige una sola cohorte compatible; si hay varias, obliga a seleccionar `context_filter`.
3. Utiliza las decisiones de familia, factor y transformación para priorizar candidatos del generador.
4. Toma los mejores candidatos individuales con evidencia suficiente y propone mutaciones de `lookback`.
5. Registra las nuevas expresiones en estado `GENERATED`, con `parent_id`, versión y operación de mutación.
6. Es idempotente: no vuelve a presentar como nuevas las propuestas ya registradas.

Ejemplo:

```python
from wqb_learning_loop import AlphaLearningLoop

loop = AlphaLearningLoop(generator, manager, learner)
proposal = loop.propose(
    source="BRAIN",
    metrics={"sharpe": {"weight": 0.6, "direction": "max"},
             "fitness": {"weight": 0.4, "direction": "max"}},
    context_filter={"region": "USA", "universe": "TOP3000", "delay": 1},
    min_alphas=5,
    min_evaluations=3,
    max_candidates=100,
    mutate_top_n=5,
)
```

Las propuestas no se envían ni simulan automáticamente. Permanecen en `GENERATED` hasta que el proceso de exportación/simulación autorizado las gestione. Una recomendación débil nunca borra una Alpha ni su historial.

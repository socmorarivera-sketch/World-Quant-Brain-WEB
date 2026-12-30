# Memoria experimental y retroalimentación dual

## Propósito

Esta capa añade persistencia al pipeline de seis módulos. Conserva cada candidato Alpha y todas sus evaluaciones para que el aprendizaje posterior pueda utilizar tanto evidencia de mercado como resultados de WorldQuant BRAIN.

## Componentes

- `wqb_memory.py`: registro SQLite de candidatos y evaluaciones append-only.
- `wqb_feedback.py`: importación de resultados tabulares de mercado y BRAIN.
- `tests/test_wqb_memory.py` y `tests/test_wqb_feedback.py`: pruebas de identidad, persistencia, validación y separación de fuentes.

## Identidad de un candidato

La identidad se calcula a partir de la expresión normalizada y su configuración. Se consideran configuración los campos disponibles como `region`, `universe`, `delay`, `decay`, `neutralization`, `truncation`, `pasteurization`, `unit`, `nan_handling`, `max_trade` e `instrument_type`.

Por tanto, la misma expresión con diferentes configuraciones constituye candidatos distintos. El mismo candidato conserva un identificador estable entre importaciones.

## Fuentes de retroalimentación

### WorldQuant BRAIN

Se reconocen, cuando están presentes, las métricas Sharpe, Fitness, Returns, Turnover, Drawdown, Subuniverse Sharpe, Self Correlation, Correlation y Stability. El identificador de simulación, fecha y otros campos no métricos se conservan como contexto.

### Mercado

Se importan las columnas numéricas como métricas de mercado, conservando el resto de campos como contexto. La fuente queda registrada como `MARKET`, separada de `BRAIN`.

## Persistencia y trazabilidad

- SQLite persiste el historial entre ejecuciones.
- Las evaluaciones se agregan; no sustituyen resultados anteriores.
- Cada evaluación conserva fuente, fecha, métricas y contexto.
- Se rechazan fuentes desconocidas, referencias a candidatos inexistentes y métricas no finitas.
- No se incorporan umbrales de aceptación ni ponderaciones arbitrarias. La capa almacena evidencia para que las reglas de selección/meta-learning sean explícitas y versionadas.

## Uso mínimo

```python
from wqb_memory import AlphaExperimentMemory
from wqb_feedback import FeedbackIngestor
import pandas as pd

memory = AlphaExperimentMemory("world_quant_brain_memory.sqlite")
ingestor = FeedbackIngestor(memory)

brain_results = pd.read_csv("brain_results.csv")
ingestor.ingest_brain_export(brain_results)

market_results = pd.read_csv("market_results.csv")
ingestor.ingest_market_export(market_results)
```

El export debe incluir una columna `expression`. Los resultados BRAIN deben incluir al menos una de las métricas reconocidas. Los resultados de mercado deben incluir al menos una columna numérica de evaluación.

## Límite actual

Esta entrega implementa la memoria y la ingestión de feedback; todavía no implementa la conexión autenticada en vivo con BRAIN, la generación automática de expresiones, ni el Meta-Learner que utiliza el historial para adaptar la búsqueda. Esas capas deben consumir esta memoria sin reemplazar los seis módulos cuantitativos originales.

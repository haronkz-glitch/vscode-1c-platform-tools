For #131, `Sync.xml` and `Content.xml` reduce the Designer exchange-plan
[descriptor and sidecar in mdclasses](https://github.com/1c-syntax/mdclasses/tree/f4facfafe069d2cf679b8adfae5bebad70d5ade1/src/test/resources/ext/designer/mdclasses/src/cf/ExchangePlans)
to one owner and one exchange participant. Names and UUID are neutral; the
object module uses the standard Code field. The test changes AutoRecord,
then deletes Content.xml, without writing the parent descriptor.

The pinned 0.8.0-rev.1 JAR on Java 25 returns the same `cf-md-object-get`
DTO for all three states. For comparison, `cf-md-exchange-plan-content-get`
on the same descriptor returns `Document.Sale/Deny`, `Document.Sale/Allow`,
then an empty list. The warm-cache assertion is specific to the first operation.

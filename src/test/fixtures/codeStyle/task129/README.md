For #131, `Sync.xml` and `Content.xml` reduce the Designer exchange-plan
[descriptor and sidecar in mdclasses](https://github.com/1c-syntax/mdclasses/tree/f4facfafe069d2cf679b8adfae5bebad70d5ade1/src/test/resources/ext/designer/mdclasses/src/cf/ExchangePlans)
to one owner and one exchange participant. Names and UUID are neutral; the
object module uses the standard Code field. The test changes AutoRecord,
then deletes Content.xml, without writing the parent descriptor.
